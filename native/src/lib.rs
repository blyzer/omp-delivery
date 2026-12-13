mod inspection;

use anyhow::{Context, Result, ensure};
use jj_lib::{
    config::StackedConfig,
    default_backend_factories::{
        default_backend_factories, default_working_copy_factories, default_working_copy_factory,
    },
    gitignore::GitIgnoreFile,
    matchers::{EverythingMatcher, NothingMatcher},
    object_id::ObjectId,
    ref_name::WorkspaceName,
    repo::Repo,
    settings::UserSettings,
    working_copy::SnapshotOptions,
    workspace::{DefaultWorkspaceLoaderFactory, Workspace, WorkspaceLoaderFactory},
};
use napi_derive::napi;
use std::path::Path;

fn error(err: anyhow::Error) -> napi::Error {
    napi::Error::from_reason(err.to_string())
}

async fn blocking<T, F>(f: F) -> napi::Result<T>
where
    F: FnOnce() -> Result<T> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|err| error(err.into()))?
        .map_err(error)
}

fn delivery_workspace_name(name: &str) -> Result<&str> {
    let Some(rest) = name.strip_prefix("delivery-") else {
        anyhow::bail!("Expected a delivery workspace");
    };
    let bytes = rest.as_bytes();
    ensure!(
        bytes.len() == 36
            && bytes[8] == b'-'
            && bytes[13] == b'-'
            && bytes[18] == b'-'
            && bytes[23] == b'-'
            && bytes.iter().enumerate().all(|(i, b)| {
                matches!(i, 8 | 13 | 18 | 23) || matches!(b, b'0'..=b'9' | b'a'..=b'f')
            }),
        "Expected a delivery workspace"
    );
    Ok(name)
}

#[napi(object)]
pub struct Origin {
    pub fetch: String,
    pub push: String,
}

#[napi]
pub async fn git_origin(cwd: String) -> napi::Result<Origin> {
    blocking(move || origin(gix::discover(cwd)?)).await
}
fn origin(repo: gix::Repository) -> Result<Origin> {
    let remote = repo.find_remote("origin")?;
    let single = |direction| -> Result<String> {
        let mut urls = remote.urls(direction);
        let url = urls.next().context("Missing Git destination")?;
        ensure!(urls.next().is_none(), "Ambiguous Git destination");
        Ok(url.to_string())
    };
    Ok(Origin {
        fetch: single(gix::remote::Direction::Fetch)?,
        push: single(gix::remote::Direction::Push)?,
    })
}

#[napi(object)]
pub struct Status {
    pub revision: String,
    pub clean: bool,
}
#[napi]
pub async fn git_strict_status(cwd: String) -> napi::Result<Status> {
    blocking(move || {
        let repo = git(&cwd)?;
        let revision = repo.head_id()?.detach();
        let mut changes = repo
            .status(gix::progress::Discard)?
            .untracked_files(gix::status::UntrackedFiles::Files)
            .index_worktree_submodules(gix::status::Submodule::Given {
                ignore: gix::submodule::config::Ignore::None,
                check_dirty: true,
            })
            .into_iter([])?;
        let clean = changes.next().transpose()?.is_none();
        ensure!(repo.head_id()?.detach() == revision, "Git HEAD moved");
        Ok(Status {
            revision: revision.to_string(),
            clean,
        })
    })
    .await
}

fn load(cwd: &str) -> Result<Workspace> {
    let cwd = Path::new(cwd);
    ensure!(cwd.is_absolute(), "Expected absolute JJ path");
    let root = cwd
        .ancestors()
        .find(|p| p.join(".jj").is_dir())
        .context("Missing JJ workspace")?;
    let loader = DefaultWorkspaceLoaderFactory.create(root)?;
    let settings = UserSettings::from_config_and_home_dir(StackedConfig::with_defaults(), None)?;
    Ok(loader.load(
        &settings,
        &default_backend_factories(),
        &default_working_copy_factories(),
    )?)
}

#[napi(object)]
pub struct Identity {
    pub root: String,
    pub revision: String,
    pub change_id: String,
    pub empty: bool,
    pub conflict: bool,
}

async fn current(
    ws: &mut Workspace,
) -> Result<(
    std::sync::Arc<jj_lib::repo::ReadonlyRepo>,
    jj_lib::commit::Commit,
)> {
    let repo = ws.load_at_head().await?;
    let id = repo
        .view()
        .get_wc_commit_id(ws.workspace_name())
        .context("Workspace has no working copy")?;
    let commit = repo.store().get_commit_async(id).await?;
    let mut lock = ws.start_working_copy_mutation().await?;
    let wc = lock.locked_wc();
    ensure!(
        wc.old_tree().tree_ids() == commit.tree_ids(),
        "Stale JJ workspace"
    );
    // Compare under the working-copy lock without committing a new identity.
    // A changed tree belongs to the user’s snapshot workflow.
    // Snapshot may write blobs/trees into the store for observed files.
    let (tree, stats) = wc
        .snapshot(&SnapshotOptions {
            base_ignores: GitIgnoreFile::empty(),
            progress: None,
            start_tracking_matcher: &EverythingMatcher,
            force_tracking_matcher: &NothingMatcher,
            max_new_file_size: 1024 * 1024,
        })
        .await?;
    ensure!(
        stats.untracked_paths.is_empty() && stats.invalid_utf8_paths.is_empty(),
        "JJ skipped working files"
    );
    ensure!(
        tree.tree_ids() == commit.tree_ids(),
        "JJ has unsnapshotted changes"
    );
    Ok((repo, commit))
}

#[napi]
pub async fn jj_snapshot(cwd: String) -> napi::Result<Identity> {
    blocking(move || {
        tokio::runtime::Handle::current().block_on(async move {
            let mut ws = load(&cwd)?;
            let (repo, commit) = current(&mut ws).await?;
            Ok(Identity {
                root: ws
                    .workspace_root()
                    .to_str()
                    .context("Invalid path")?
                    .to_owned(),
                revision: commit.id().hex(),
                change_id: commit.change_id().reverse_hex(),
                empty: commit.is_empty(repo.index()).await?,
                conflict: commit.has_conflict(),
            })
        })
    })
    .await
}

#[napi]
pub async fn jj_add(cwd: String, path: String, name: String) -> napi::Result<bool> {
    blocking(move || {
        tokio::runtime::Handle::current().block_on(async move {
            let mut ws = load(&cwd)?;
            let (repo, commit) = current(&mut ws).await?;
            let target = Path::new(&path);
            ensure!(
                !commit.has_conflict(),
                "Cannot lease a conflicting working copy"
            );
            let root = ws.workspace_root().canonicalize()?;
            let parent = target
                .parent()
                .context("Invalid workspace target")?
                .canonicalize()?;
            ensure!(
                target.is_absolute() && !parent.starts_with(&root),
                "Expected external workspace path"
            );
            let name = WorkspaceName::new(delivery_workspace_name(&name)?);
            ensure!(
                repo.view().get_wc_commit_id(name).is_none(),
                "Workspace already exists"
            );
            std::fs::create_dir(target)?;
            let (mut child, repo) = match Workspace::init_workspace_with_existing_repo(
                target,
                ws.repo_path(),
                &repo,
                default_working_copy_factory().as_ref(),
                name.to_owned(),
                Some(ws.workspace_name()),
            )
            .await
            {
                Ok(value) => value,
                Err(err) => {
                    let _ = std::fs::remove_dir(target);
                    return Err(err.into());
                }
            };
            let mut tx = repo.start_transaction();
            tx.set_workspace_name(ws.workspace_name());
            let child_commit = tx.repo_mut().check_out(name.to_owned(), &commit).await?;
            tx.repo_mut().rebase_descendants().await?;
            let result = tx.commit("initialize delivery workspace").await?;
            child
                .check_out(result.op_id().clone(), None, &child_commit)
                .await?;
            Ok(true)
        })
    })
    .await
}

#[napi]
pub async fn jj_forget(cwd: String, name: String) -> napi::Result<bool> {
    blocking(move || {
        tokio::runtime::Handle::current().block_on(async move {
            let ws = load(&cwd)?;
            let repo = ws.load_at_head().await?;
            let name = WorkspaceName::new(delivery_workspace_name(&name)?);
            ensure!(
                name != ws.workspace_name(),
                "Expected a delivery workspace"
            );
            if repo.view().get_wc_commit_id(name).is_none() {
                ws.repo_loader().workspace_store().forget(&[name])?;
                return Ok(true);
            }
            let mut tx = repo.start_transaction();
            tx.set_workspace_name(ws.workspace_name());
            tx.repo_mut().remove_workspace(name).await?;
            tx.repo_mut().rebase_descendants().await?;
            tx.commit("forget delivery workspace").await?;
            ws.repo_loader().workspace_store().forget(&[name])?;
            Ok(true)
        })
    })
    .await
}

// Reopen with replacement objects disabled for both identity and status.
fn git(cwd: &str) -> Result<gix::Repository> {
    ensure!(Path::new(cwd).is_absolute(), "Expected absolute Git path");
    let found = gix::discover(cwd)?;
    let repo = gix::open::Options::default()
        .config_overrides(["core.useReplaceRefs=false", "status.showUntrackedFiles=all"])
        .open(found.path())?
        .to_thread_local();
    ensure!(
        repo.workdir() == found.workdir() && repo.workdir().is_some(),
        "Unexpected Git worktree"
    );
    Ok(repo)
}
#[napi]
pub async fn git_root(cwd: String) -> napi::Result<String> {
    blocking(move || {
        git(&cwd)?
            .workdir()
            .and_then(Path::to_str)
            .map(str::to_owned)
            .context("Invalid Git root")
    })
    .await
}
#[napi]
pub async fn git_head(cwd: String) -> napi::Result<String> {
    blocking(move || Ok(git(&cwd)?.head_id()?.to_string())).await
}
#[napi]
pub async fn git_tree(cwd: String, revision: String) -> napi::Result<String> {
    blocking(move || {
        let repo = git(&cwd)?;
        let commit = repo.find_commit(revision.parse::<gix::ObjectId>()?)?;
        Ok(commit.tree_id()?.to_string())
    })
    .await
}
#[napi]
pub async fn jj_root(cwd: String) -> napi::Result<String> {
    blocking(move || {
        load(&cwd)?
            .workspace_root()
            .to_str()
            .map(str::to_owned)
            .context("Invalid JJ root")
    })
    .await
}
#[napi]
pub async fn jj_origin(cwd: String) -> napi::Result<Origin> {
    blocking(move || {
        tokio::runtime::Handle::current().block_on(async move {
            let ws = load(&cwd)?;
            let repo = ws.load_at_head().await?;
            let backend = repo
                .store()
                .backend_impl::<jj_lib::git_backend::GitBackend>()
                .context("Expected a Git-backed JJ workspace")?;
            origin(backend.git_repo())
        })
    })
    .await
}
