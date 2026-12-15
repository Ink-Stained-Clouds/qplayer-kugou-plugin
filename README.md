# 酷狗音乐 · QPlayer 音源插件

为 QPlayer 提供酷狗音乐音源。

## 功能

- 搜索歌曲、专辑；歌曲、专辑、歌单、歌手详情
- 首页推荐歌单
- 播放：免费歌曲播放完整音轨；VIP 歌曲在未登录或无权限时播放 60 秒试听（标记为试听）
- 歌词（KRC 逐字歌词转换为 LRC）
- 登录：
  - **扫码登录**：在酷狗音乐 App 中扫码并确认
  - **Token 登录**：粘贴 `userid=…;token=…`，或 www.kugou.com 的 Cookie（含 `KuGoo=KugooID=…&t=…`），插件会先向服务器校验，校验通过后才保存
- 登录后可以查看账号资料和“我的歌单”（个人云歌单），也可以按账号权限获取高音质或完整播放地址

## 权限

`network`、`clearTextNetwork`（部分酷狗公开接口仅支持 HTTP）、`credentials`（登录凭据会加密保存，退出登录时删除）。

## 构建

```bash
./scripts/package.sh
python scripts/verify-package.py dist/*.qplug
```

## 声明

本插件仅供学习交流使用，音乐版权归酷狗音乐及版权方所有。
