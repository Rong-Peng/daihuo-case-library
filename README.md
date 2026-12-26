# 带货案例库

AI 短剧带货爆款案例库：按行业/拍法筛选案例、看原帖、生成复刻指令；登录后粘贴抖音/小红书/视频号链接自动解析入库。

- 线上地址：https://daihuo-case-library.pages.dev/
- 前端：单文件 index.html，部署于 Cloudflare Pages
- 数据：Supabase（cases 表，公开只读；入库走 Edge Function parse-douyin，仅站长账号可写）
- 链接解析：Monid API（密钥存 Supabase Secrets，不在代码里）
- 初始 91 条案例数据来自 Helans 开源库 2026-12-21 快照，封面/视频版权归原作者
- 许可证：本仓库代码采用 MIT 许可证（见 LICENSE）；案例数据、封面与视频内容不在授权范围内，版权归各自原作者
