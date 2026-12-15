// Inspect recorded JJ state without snapshotting the user's working files.
use super::{blocking, load};
use anyhow::Context;
use futures_util::{StreamExt, TryStreamExt};
use jj_lib::{
    git::REMOTE_NAME_FOR_LOCAL_GIT_REPO, object_id::ObjectId, op_walk, repo::Repo,
    revset::ResolvedRevsetExpression,
};
use napi_derive::napi;

// load_at_head() can merge divergent operations. Inspection must never do so.
async fn recorded(
    ws: &jj_lib::workspace::Workspace,
) -> anyhow::Result<std::sync::Arc<jj_lib::repo::ReadonlyRepo>> {
    let loader = ws.repo_loader();
    let heads =
        op_walk::get_current_head_ops(loader.op_store(), loader.op_heads_store().as_ref()).await?;
    let [head] = heads.as_slice() else {
        anyhow::bail!("Expected a single JJ operation head")
    };
    let repo = ws.load_at(head).await?;
    let name = ws.workspace_name();
    let revision = repo
        .view()
        .get_wc_commit_id(name)
        .context("Workspace has no working copy")?;
    // Another workspace can advance the operation without changing our commit.
    // Read the checkout's recorded view without snapshotting or updating it.
    let checkout = ws.working_copy().operation_id();
    if checkout != head.id() {
        // GC can remove the checkout's operation. Keep other store errors intact.
        let previous = match loader.load_operation(checkout).await {
            Err(jj_lib::op_store::OpStoreError::ObjectNotFound { .. }) => {
                anyhow::bail!("Stale JJ workspace")
            }
            result => result?,
        };
        let view = previous.view().await?;
        anyhow::ensure!(
            view.get_wc_commit_id(name) == Some(revision),
            "Stale JJ workspace"
        );
    }
    Ok(repo)
}

#[napi(object)]
pub struct Bookmark {
    pub name: String,
    pub added: Vec<String>,
    pub removed: Vec<String>,
    pub conflict: bool,
}

#[napi]
pub async fn jj_bookmarks(cwd: String) -> napi::Result<Vec<Bookmark>> {
    blocking(move || {
        tokio::runtime::Handle::current().block_on(async move {
            let repo = recorded(&load(&cwd)?).await?;
            Ok(repo
                .view()
                .local_bookmarks()
                .map(|(name, target)| Bookmark {
                    name: name.as_str().to_owned(),
                    added: target.present_adds().map(ObjectId::hex).collect(),
                    removed: target.present_removes().map(ObjectId::hex).collect(),
                    conflict: !target.is_resolved(),
                })
                .collect())
        })
    })
    .await
}

#[napi(object)]
pub struct WorkspaceRow {
    pub name: String,
    pub revision: String,
    pub current: bool,
}

#[napi]
pub async fn jj_workspaces(cwd: String) -> napi::Result<Vec<WorkspaceRow>> {
    blocking(move || {
        tokio::runtime::Handle::current().block_on(async move {
            let ws = load(&cwd)?;
            let repo = recorded(&ws).await?;
            Ok(repo
                .view()
                .wc_commit_ids()
                .iter()
                .map(|(name, id)| WorkspaceRow {
                    name: name.as_str().to_owned(),
                    revision: id.hex(),
                    current: name.as_str() == ws.workspace_name().as_str(),
                })
                .collect())
        })
    })
    .await
}

#[napi(object)]
pub struct OperationRow {
    pub id: String,
    pub parents: Vec<String>,
    pub description: String,
    pub snapshot: bool,
}

#[napi]
pub async fn jj_operations(cwd: String) -> napi::Result<Vec<OperationRow>> {
    blocking(move || {
        tokio::runtime::Handle::current().block_on(async move {
            let repo = recorded(&load(&cwd)?).await?;
            let ops = op_walk::walk_ancestors(std::slice::from_ref(repo.operation()))
                .take(15)
                .try_collect::<Vec<_>>()
                .await?;
            Ok(ops
                .iter()
                .map(|op| OperationRow {
                    id: op.id().hex(),
                    parents: op.parent_ids().iter().map(ObjectId::hex).collect(),
                    description: op.metadata().description.clone(),
                    snapshot: op.metadata().is_snapshot,
                })
                .collect())
        })
    })
    .await
}

#[napi(object)]
pub struct StackRow {
    pub revision: String,
    pub change_id: String,
    pub parents: Vec<String>,
    pub summary: String,
    pub conflict: bool,
    // Local bookmarks pointing at this commit.
    pub bookmarks: Vec<String>,
    // Reachable from a bookmark on a real remote (not the colocated "git"
    // pseudo-remote): already pushed. A pushed PR branch is still part of
    // the stack, so use `trunk` to find the stack, not this.
    pub remote: bool,
    // Already in trunk: reachable from main, master or trunk on the origin
    // or upstream remote, as jj's default trunk() alias reads it. The root
    // commit always is. Rows with trunk false are the stack.
    pub trunk: bool,
}

#[napi]
pub async fn jj_stack(cwd: String, depth: Option<f64>) -> napi::Result<Vec<StackRow>> {
    // Take a JS number as is: napi's u32 conversion would truncate 1.5 and
    // wrap 2**32 + 3 into range.
    let depth = depth.unwrap_or(20.0);
    if depth.fract() != 0.0 || !(1.0..=1000.0).contains(&depth) {
        return Err(napi::Error::from_reason(
            "Stack depth must be an integer from 1 to 1000",
        ));
    }
    let depth = depth as u64;
    blocking(move || {
        tokio::runtime::Handle::current().block_on(async move {
            let ws = load(&cwd)?;
            let repo = recorded(&ws).await?;
            let head = repo
                .view()
                .get_wc_commit_id(ws.workspace_name())
                .context("Workspace has no working copy")?;
            // Match ancestors(@, depth) across every parent, including merges.
            let window = ResolvedRevsetExpression::commit(head.clone()).ancestors_range(0..depth);
            let revset = window.clone().evaluate(repo.as_ref())?;
            let view = repo.view();
            let pushed: Vec<_> = view
                .all_remote_bookmarks()
                .filter(|(symbol, _)| symbol.remote != REMOTE_NAME_FOR_LOCAL_GIT_REPO)
                .flat_map(|(_, remote)| remote.target.present_adds().cloned())
                .collect();
            let trunk_heads: Vec<_> = view
                .all_remote_bookmarks()
                .filter(|(symbol, _)| {
                    ["origin", "upstream"].contains(&symbol.remote.as_str())
                        && ["main", "master", "trunk"].contains(&symbol.name.as_str())
                })
                .flat_map(|(_, remote)| remote.target.present_adds().cloned())
                .collect();
            // Ancestors of `heads` inside the window, as a set.
            let within = |heads: Vec<_>| {
                let expression = ResolvedRevsetExpression::commits(heads)
                    .ancestors()
                    .intersection(&window);
                let repo = repo.clone();
                async move {
                    anyhow::Ok(
                        expression
                            .evaluate(repo.as_ref())?
                            .stream()
                            .try_collect::<std::collections::HashSet<_>>()
                            .await?,
                    )
                }
            };
            let on_remote = within(pushed).await?;
            let in_trunk = within(trunk_heads).await?;
            let root = repo.store().root_commit_id().clone();
            let mut ids = revset.stream();
            let mut rows = Vec::new();
            while let Some(id) = ids.try_next().await? {
                let commit = repo.store().get_commit_async(&id).await?;
                rows.push(StackRow {
                    revision: id.hex(),
                    change_id: commit.change_id().reverse_hex(),
                    parents: commit.parent_ids().iter().map(ObjectId::hex).collect(),
                    summary: commit
                        .description()
                        .lines()
                        .next()
                        .unwrap_or_default()
                        .to_owned(),
                    conflict: commit.has_conflict(),
                    bookmarks: view
                        .local_bookmarks_for_commit(&id)
                        .map(|(name, _)| name.as_str().to_owned())
                        .collect(),
                    remote: on_remote.contains(&id),
                    trunk: id == root || in_trunk.contains(&id),
                });
            }
            Ok(rows)
        })
    })
    .await
}
