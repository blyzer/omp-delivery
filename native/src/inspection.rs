// Inspect recorded JJ state without snapshotting the user's working files.
use super::{blocking, load};
use anyhow::Context;
use futures_util::{StreamExt, TryStreamExt};
use jj_lib::{object_id::ObjectId, op_walk, repo::Repo, revset::ResolvedRevsetExpression};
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
}

#[napi]
pub async fn jj_stack(cwd: String) -> napi::Result<Vec<StackRow>> {
    blocking(move || {
        tokio::runtime::Handle::current().block_on(async move {
            let ws = load(&cwd)?;
            let repo = recorded(&ws).await?;
            let head = repo
                .view()
                .get_wc_commit_id(ws.workspace_name())
                .context("Workspace has no working copy")?;
            // Match ancestors(@, 20) across every parent, including merges.
            let revset = ResolvedRevsetExpression::commit(head.clone())
                .ancestors_range(0..20)
                .evaluate(repo.as_ref())?;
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
                });
            }
            Ok(rows)
        })
    })
    .await
}
