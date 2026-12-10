# Bluesky 收藏下载

简体中文 | [English](README.md)

将 Bluesky 收藏转化为下载任务流——[Vault Flow](https://github.com/TanMusong/vault-flow) 的 Bluesky 数据源 Provider。

## 这是什么

按配置的间隔拉取 Bluesky 书签（Bookmarks）列表，把每条帖子的图片/视频（含画廊与内嵌视频）描述为下载请求交给 Vault Flow 核心程序下载归档。书签保留不动；文件名以帖子 rkey 生成。

核心程序负责传输、并发、重试、下载记录与预览；本包只负责采集与描述。

## 安装

- **Web UI（推荐）**：Vault Flow「数据源」页面找到「Bluesky 收藏下载」，点击安装/更新。
- **手动**：从 [Releases](https://github.com/TanMusong/vault-flow-provider-bluesky-saved/releases) 下载 `provider.zip`，在数据源页面导入。

## 登录与配置

| 配置项 | 说明 |
|--------|------|
| 用户名 | Bluesky handle（如 `your-handle.bsky.social`） |
| 应用密码 | 在 Bluesky 设置 → 隐私与安全 → App passwords 生成（非账户密码） |
| 任务名称 | 用于下载目录的 `{task}` 变量 |
| 下载路径模板 | 相对下载目录的存放路径，变量：`{type}/{task}/{author}/{author_id}` |

登录会话保存在 Provider 存储（`ctx.storage`）中。登录失效时任务会标记为「登录失效」并暂停调度，重新登录后恢复。

## 开发

```bash
npm ci
npm run build
```

实现 `@vault-flow/provider-api` 的 `VaultProvider` 接口；API 参考见
[vault-flow-provider-api](https://github.com/TanMusong/vault-flow-provider-api)。

## 许可证

MIT
