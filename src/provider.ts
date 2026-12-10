import type { VaultProvider, ProviderContext, DownloadFile, AddTaskResult, DeleteTaskResult, ExecuteTaskResult, TaskErrorResult } from '@vault-flow/provider-api';
import { MediaType, FileStatus, TaskState } from '@vault-flow/provider-api';
import { Client } from '@atproto/lex';
import { PasswordSession, type SessionData } from '@atproto/lex-password-session';
import { app } from '@bsky/sdk/lexicons';

const STORAGE_KEY_SESSION = 'bluesky_session';
const STORAGE_KEY_USER = 'bluesky_user';
const BOOKMARK_LIMIT = 50;

interface BlueskyUser {
  did: string;
  handle: string;
  displayName?: string;
}

function sanitizeDirName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim() || 'unknown';
  // Filesystems cap name components (~255 bytes); names can be arbitrarily long.
  return cleaned.slice(0, 60).replace(/\.+$/, '').replace(/\s+$/, '') || 'unknown';
}

function getRkeyFromUri(atUri: string): string {
  const parts = atUri.split('/');
  return parts[parts.length - 1] || atUri;
}

export class BlueskySavedProvider implements VaultProvider {
  constructor() { }

  async addTask(ctx: ProviderContext): Promise<AddTaskResult | TaskErrorResult> {
    const config = ctx.config;
    const identifier = config.identifier as string;
    const appPassword = config.app_password as string;

    if (!identifier || !appPassword) {
      return { success: false, message: 'identifier and app_password are required' };
    }

    const taskName = String(config.taskName ?? '').trim();
    if (!taskName) {
      return { success: false, message: 'taskName is required' };
    }

    try {
      const session = await PasswordSession.login({
        service: 'https://bsky.social',
        identifier,
        password: appPassword,
      });

      const client = new Client(session);
      const profile = await client.call(app.bsky.actor.getProfile, { actor: session.did });

      const user: BlueskyUser = {
        did: session.did,
        handle: profile.handle,
        displayName: profile.displayName,
      };

      ctx.storage.set(STORAGE_KEY_SESSION, session.session);
      ctx.storage.set(STORAGE_KEY_USER, user);

      return { success: true, name: taskName };
    } catch (error: any) {
      return { success: false, message: `Login failed: ${error.message || error}` };
    }
  }

  async deleteTask(ctx: ProviderContext, taskId: string): Promise<DeleteTaskResult | TaskErrorResult> {
    ctx.storage.remove(STORAGE_KEY_SESSION);
    ctx.storage.remove(STORAGE_KEY_USER);
    return { success: true };
  }

  async onTaskConfigUpdate(_ctx: ProviderContext, _taskId: string): Promise<DeleteTaskResult | TaskErrorResult> {
    return { success: true };
  }

  async executeTask(ctx: ProviderContext): Promise<ExecuteTaskResult> {
    const startTime = Date.now();
    const config = ctx.config;
    const maxRetries = 3; // fixed retry policy (config item removed)

    let activeUser = ctx.storage.get<BlueskyUser>(STORAGE_KEY_USER);
    let client: Client | undefined;

    if (activeUser) {
      try {
        const sessionData = ctx.storage.get<SessionData>(STORAGE_KEY_SESSION);
        if (sessionData) {
          const session = await PasswordSession.resume(sessionData, {
            onUpdated: (data: SessionData) => ctx.storage.set(STORAGE_KEY_SESSION, data),
            onDeleted: () => {
              ctx.storage.remove(STORAGE_KEY_SESSION);
              ctx.storage.remove(STORAGE_KEY_USER);
              activeUser = undefined;
            },
          });
          client = new Client(session);
        } else {
          throw new Error('No session data');
        }
      } catch {
        activeUser = undefined;
      }
    }

    if (!activeUser || !client) {
      try {
        const identifier = config.identifier as string;
        const appPassword = config.app_password as string;

        const session = await PasswordSession.login({
          service: 'https://bsky.social',
          identifier,
          password: appPassword,
          onUpdated: (data: SessionData) => ctx.storage.set(STORAGE_KEY_SESSION, data),
        });

        const profile = await new Client(session).call(app.bsky.actor.getProfile, { actor: session.did });
        activeUser = {
          did: session.did,
          handle: profile.handle,
          displayName: profile.displayName,
        };
        ctx.storage.set(STORAGE_KEY_USER, activeUser);

        client = new Client(session);
      } catch (loginError: any) {
        return {
          state: TaskState.LoginExpired,
          message: `Login failed: ${loginError.message || loginError}`,
          downloaded: 0,
          failed: 0,
          total: 0,
          duration: Date.now() - startTime,
        };
      }
    }

    let totalDownloaded = 0;
    let totalFailed = 0;
    let totalProcessed = 0;
    let cursor: string | undefined;
    let hasMore = true;

    while (hasMore) {
      let bookmarks: any[] = [];
      let fetchSuccess = false;

      for (let retry = 0; retry <= maxRetries; retry++) {
        try {
          const params: Record<string, unknown> = { limit: BOOKMARK_LIMIT };
          if (cursor) params.cursor = cursor;

          const response = await client.call(app.bsky.bookmark.getBookmarks, params);
          bookmarks = response.bookmarks || [];
          cursor = response.cursor;
          fetchSuccess = true;
          break;
        } catch (error: any) {
          if (retry === maxRetries) {
            ctx.addLog('error', `Failed to fetch bookmarks after ${maxRetries} retries: ${error.message}`);
            return {
              state: TaskState.Error,
              message: `Failed to fetch bookmarks: ${error.message}`,
              downloaded: totalDownloaded,
              failed: totalFailed,
              total: totalProcessed,
              duration: Date.now() - startTime,
            };
          }
          await new Promise(r => setTimeout(r, 1000 * (retry + 1)));
        }
      }

      if (!fetchSuccess) break;

      if (bookmarks.length < BOOKMARK_LIMIT) {
        hasMore = false;
      }

      for (const bookmark of bookmarks) {
        totalProcessed++;
        ctx.emitTaskProgress(totalProcessed, totalProcessed);

        if (bookmark.item?.$type === 'app.bsky.feed.defs#blockedPost' ||
          bookmark.item?.$type === 'app.bsky.feed.defs#notFoundPost') {
          continue;
        }

        const post = bookmark.item;
        if (!post || !post.embed) {
          continue;
        }

        const postId = getRkeyFromUri(post.uri);
        const postUri = post.uri;
        if (ctx.hasSuccessfulDownloadRecord(postId)) {
          await client.call(app.bsky.bookmark.deleteBookmark, { uri: postUri });
          continue;
        }

        const author = post.author;
        const authorId = author?.handle || 'unknown';
        const authorName = author?.displayName || authorId;
        const record = post.record as any;
        const desc = record?.text || '';

        const files = this.extractFiles(post.embed, author?.did, postId);

        if (files.length === 0) {
          continue;
        }

        const taskName = config.taskName as string || 'default';
        const downloadPath = this.buildDownloadPath(config.downloadPath as string, {
          type: 'bluesky',
          task: sanitizeDirName(taskName),
          author_id: sanitizeDirName(authorId),
          author: sanitizeDirName(authorName),
        });

        const unsubscribe = ctx.onDownloadEvent((ev) => {
          if (ev.type === 'error') ctx.addLog('warn', `Download failed: ${ev.filename} — ${ev.message}`);
          else if (ev.type === 'wait') ctx.addLog('info', `Download queued: ${ev.filename}`);
        });
        try {
          // All transfers run in the core (bounded concurrency, retries and
          // record writing) — this provider only describes what to download.
          const result = await ctx.download({
            postId,
            author: authorName,
            authorId,
            desc,
            files: files.map((f) => {
              const videoFile = f as any;
              const urls = videoFile.authorDid && videoFile.cid
                ? [`https://bsky.social/xrpc/com.atproto.sync.getBlob?did=${videoFile.authorDid}&cid=${videoFile.cid}`]
                : [f.url].filter(Boolean);
              return {
                type: f.type,
                filename: f.filename,
                urls,
                savePath: ctx.path.join(ctx.downloadDir, downloadPath, f.filename),
              };
            }),
            dataJson: {
              downloadPath,
              createdAt: post.indexedAt,
              detailUrl: `https://bsky.app/profile/${authorId}/post/${postId}`,
              raw: bookmark.item,
            },
          });

          if (result.success) {
            totalDownloaded++;
            for (let retry = 0; retry <= maxRetries; retry++) {
              try {
                await client.call(app.bsky.bookmark.deleteBookmark, { uri: postUri });
                break;
              } catch (error: any) {
                if (retry === maxRetries) {
                  ctx.addLog('warn', `Failed to delete bookmark ${postUri}: ${error.message}`);
                } else {
                  await new Promise(r => setTimeout(r, 1000 * (retry + 1)));
                }
              }
            }
          } else {
            totalFailed++;
            ctx.addLog('warn', `Download failed: ${postId} | failed files: ${result.files.filter(f => !f.success).map(f => f.filename).join(', ')}`);
          }
        } finally {
          unsubscribe();
        }
      }
    }

    return {
      state: totalFailed > 0 && totalDownloaded === 0 ? TaskState.Error : TaskState.Success,
      message: `Downloaded: ${totalDownloaded}, Failed: ${totalFailed}, Total: ${totalProcessed}`,
      downloaded: totalDownloaded,
      failed: totalFailed,
      total: totalProcessed,
      duration: Date.now() - startTime,
    };
  }

  private extractFiles(embed: any, authorDid?: string, postId?: string): DownloadFile[] {
    const files: DownloadFile[] = [];
    const prefix = postId ? `${postId}_` : '';

    if (embed.$type === 'app.bsky.embed.images#view') {
      for (let i = 0; i < (embed.images?.length || 0); i++) {
        const img = embed.images[i];
        const ext = this.getExtFromUrl(img.fullsize) || '.jpg';
        files.push({
          type: MediaType.Image,
          filename: `${prefix}image_${i}${ext}`,
          url: img.fullsize,
          fileSize: 0,
          fileExpectedSize: 0,
          fileStatus: FileStatus.Downloading,
        });
      }
    } else if (embed.$type === 'app.bsky.embed.video#view') {
      const file: any = {
        type: MediaType.Video,
        filename: `${prefix}video.mp4`,
        url: embed.playlist,
        fileSize: 0,
        fileExpectedSize: 0,
        fileStatus: FileStatus.Downloading,
      };
      if (authorDid && embed.cid) {
        file.authorDid = authorDid;
        file.cid = embed.cid;
      }
      files.push(file);
    } else if (embed.$type === 'app.bsky.embed.gallery#view') {
      for (let i = 0; i < (embed.items?.length || 0); i++) {
        const item = embed.items[i];
        if (item.$type === 'app.bsky.embed.gallery#viewImage') {
          const ext = this.getExtFromUrl(item.fullsize) || '.jpg';
          files.push({
            type: MediaType.Image,
            filename: `${prefix}gallery_${i}${ext}`,
            url: item.fullsize,
            fileSize: 0,
            fileExpectedSize: 0,
            fileStatus: FileStatus.Downloading,
          });
        }
      }
    } else if (embed.$type === 'app.bsky.embed.recordWithMedia#view') {
      if (embed.media?.$type === 'app.bsky.embed.images#view') {
        for (let i = 0; i < (embed.media.images?.length || 0); i++) {
          const img = embed.media.images[i];
          const ext = this.getExtFromUrl(img.fullsize) || '.jpg';
          files.push({
            type: MediaType.Image,
            filename: `${prefix}image_${i}${ext}`,
            url: img.fullsize,
            fileSize: 0,
            fileExpectedSize: 0,
            fileStatus: FileStatus.Downloading,
          });
        }
      } else if (embed.media?.$type === 'app.bsky.embed.video#view') {
        const file: any = {
          type: MediaType.Video,
          filename: `${prefix}video.mp4`,
          url: embed.media.playlist,
          fileSize: 0,
          fileExpectedSize: 0,
          fileStatus: FileStatus.Downloading,
        };
        if (authorDid && embed.media.cid) {
          file.authorDid = authorDid;
          file.cid = embed.media.cid;
        }
        files.push(file);
      }
    }

    return files;
  }

  private getExtFromUrl(url: string): string | null {
    try {
      const pathname = new URL(url).pathname;
      const match = pathname.match(/\.(jpg|jpeg|png|gif|webp|mp4|mov|gifv)$/i);
      return match ? match[0] : null;
    } catch {
      return null;
    }
  }

  private buildDownloadPath(template: string, vars: Record<string, string>): string {
    let result = template;
    for (const [key, value] of Object.entries(vars)) {
      result = result.replace(new RegExp(`\\{${key}\\}`, 'g'), value);
    }
    return result;
  }
}
