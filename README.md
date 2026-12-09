# bgm

用中文表格浏览 Bangumi，或用 `--json` 将收藏交给脚本。支持公开查询、OAuth 2.0 登录、私密收藏和批量更新分集进度。使用 Bun 和 TypeScript，无第三方包依赖。

## 安装

需要 Bun 1.3+。在仓库目录执行：

```sh
bun run install:bin
bgm --version
bgm calendar --today
```

安装目标为 `/usr/local/bin/bgm`，运行时 `bun` 需在 `PATH` 中。若安装目录需要提权，可用 `bun run build` 后执行 `sudo install -m 0755 dist/bgm /usr/local/bin/bgm`。运行全部单测使用 `bun test`，无需安装 npm 包。

## 官方 OAuth 登录

1. 在 Bangumi 的开发者页面建立应用，回调地址填写 **`http://127.0.0.1:18923/callback`**。协议、主机名、端口、路径须与 CLI 完全一致。使用其他端口时，同时修改应用登记的地址并向 `auth login` 传入 `--port N`。[Bangumi 应用管理](https://bgm.tv/dev/app)
2. 配置 App ID 和 App Secret。可在当前进程环境提供 `BGM_CLIENT_ID`、`BGM_CLIENT_SECRET`，也可用 `auth app` 保存到本机。下面的 Bash 示例使用隐藏输入读取 Secret。

   ```bash
   read -rp 'App ID: ' app_id
   read -rsp 'App Secret: ' app_secret; printf '\n'
   bgm auth app --client-id "$app_id" --client-secret "$app_secret"
   unset app_id app_secret
   ```

3. 运行 `bgm auth login`。CLI 在本机环回地址监听一次回调，打开官方授权页，校验本次随机 `state`，用授权码换取令牌，并通过 `/v0/me` 核实和保存用户名、用户 ID。

   ```sh
   bgm auth status
   bgm me --json
   bgm watching --all
   ```

后续请求自动在令牌即将到期时续期。服务端返回 HTTP 401 时，OAuth 会话可刷新后重试一次。新令牌原子写回 `~/.config/bgm/config.json`（`0600`）。仅通过环境变量提供应用凭据时，后续需要续期的进程也要能读取这两个变量。若在 Bangumi 撤销了授权，请重新运行 `bgm auth login`。[官方授权流程](https://github.com/bangumi/api/blob/master/docs-raw/How-to-Auth.md)

### 无头 Linux / SSH

在服务器运行 `bgm auth login --no-browser`，在个人电脑的浏览器打开终端提供的官方授权链接。授权后，把浏览器地址栏里的**完整回调 URL** 粘贴回原终端，即使浏览器显示本机无法连接也可以。CLI 会检查回调地址和 `state`。也支持在该交互提示中手动粘贴单次授权码。授权码有效期为 60 秒；请勿将回调 URL、授权码或配置文件贴进工单或聊天记录。

### PAT 或只查公开用户

```bash
# 不建 OAuth 应用：用个人令牌登录，并验证令牌所属账号。
read -rsp 'Bangumi PAT: ' pat; printf '\n'
printf '%s' "$pat" | bgm auth login --token-stdin
unset pat

# 只查公开收藏：保存默认用户名即可，也可以每次显式传入用户名。
bgm auth set --username sai
bgm list sai --status doing --limit 3 --json
```

`auth login --token <pat>` 和 `auth set --token <pat>` 也可接受命令行参数。推荐标准输入或环境变量，避免 Secret、PAT 出现在命令历史或进程参数中。PAT 到期后须更换。[个人令牌管理](https://next.bgm.tv/demo/access-token)

## 命令

| 命令 | 用途与参数 |
| --- | --- |
| `bgm auth app --client-id ID --client-secret SECRET` | 保存 OAuth 应用凭据 |
| `bgm auth login` | 官方授权登录。支持 `--no-browser`、`--port N`，或使用 `--token PAT` / `--token-stdin` 登录 |
| `bgm auth set` | 保存 `--username ID` 或 `--token PAT` / `--token-stdin` |
| `bgm auth status` / `bgm me` | 验证当前公开身份或令牌所属账号 |
| `bgm watching [用户名]` | 在看列表，默认动画。支持 `--type`、`--limit N`、`--all` |
| `bgm list [用户名]` | 查询全部收藏。支持 `--status`、`--type`、`--search 关键词`、`--limit N`、`--all` |
| `bgm episodes <条目ID>` | 查询分集、集号及个人已看状态。支持 `--all`、`--limit N` |
| `bgm search <关键词>` | 搜索条目，支持 `--type`、`--limit N`，默认 10 条 |
| `bgm subject <条目ID>` | 查看标题、评分、标签和简介 |
| `bgm calendar` | 每周放送表，`--today` 只看北京时间当天 |
| `bgm mark <条目ID>` | 更新自己的收藏。可组合 `--status 状态`、`--rate 1..10`、`--ep N`、`--comment 短评` |

类型取值为 `anime`、`book`、`music`、`game`、`real`、`all`。状态取值为 `wish`、`done`、`doing`、`on_hold`、`dropped`；查询还接受 `all`。收藏列表默认返回 30 条。`--limit N` 限制最终结果的条数，`--all` 自动翻到末页，两者互斥。`list --search` 对中文名和原名进行大小写不敏感的子串匹配，跨页筛选后再计数。

```sh
bgm search '葬送的芙莉莲' --type anime --limit 3
bgm subject 400602
bgm episodes 400602 --all
bgm mark 400602 --status doing --rate 9 --ep 3 --comment '看到第三集'
```

`--ep N` 按 Bangumi 的正片显示集号（`sort`）标记至 N，跳过特别篇和已看集。续作可能从大于 1 的集号开始。省略 `--status` 时保留已有收藏状态；首次建立收藏时默认加入「在看」。`--comment ''` 可清空短评。

## 私密收藏与 Agent 输出

登录后直接运行 `bgm watching` 或 `bgm list --all` 即可读取本人的收藏。显式传入其他用户名时，结果受 Bangumi 对该身份的可见性限制。中文列表使用 `[私密]` 标识私密收藏，JSON 保留 `private` 布尔值。登录后的 `episodes` 还会显示个人状态和可查到的条目收藏隐私属性；匿名查询的 `watched` 和 `collection_type` 为 `null`。

```sh
bgm list --status doing --all --json | jq '.[] | select(.private == true) | {subject_id, ep_status}'
bgm episodes 400602 --all --json | jq '[.[] | select(.watched == true) | .sort]'
bgm search '葬送的芙莉莲' --limit 3 --json | jq '.[] | {id, name_cn, name}'
```

所有命令接受 `--json`。成功时 stdout 只含一份 JSON；列表类命令返回数组，详情及写入结果返回对象。授权提示和错误使用 stderr。退出码 `0` 表示成功，`1` 表示执行或网络错误，`2` 表示参数错误。`jq` 仅用于以上示例。

应用密钥和令牌保存在用户主目录，项目不附带公共 App Secret。数据请求使用带项目标识的 User-Agent 访问 `api.bgm.tv`，OAuth 使用 `bgm.tv`。[官方 API](https://bangumi.github.io/api/) · [MPL-2.0 许可证](LICENSE)
