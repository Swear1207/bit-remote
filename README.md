# bit远程助手 V3.1

面向手机浏览器的 qBittorrent 和 Transmission 多下载器管理工具。支持实时流量、跨页选择、添加种子、批量控制、辅种提醒和任务详情。

## 飞牛 Docker Compose 部署

1. 解压项目，将 .env.example 复制为 config.env，设置 BIT_PASSWORD，其他下载器参数可以留空。若使用 Docker Compose，HOST 和 PORT 由 compose.yaml 指定。
2. 在飞牛 Docker 的 Compose 中选中项目目录并启动，或运行 docker compose up -d。
3. 在浏览器打开 http://NAS地址:43127 ，使用 bit 和 BIT_PASSWORD 登录。通过“下载器”添加 qBittorrent WebUI 或 Transmission RPC 地址。外网请通过 HTTPS 反向代理访问。
4. 配置保存在 bit-data 卷，内含明文下载器凭据，请妥善保管。升级时保留原项目名、卷和 config.env。升级包解压后合并同名文件夹，重启容器。

## 使用说明

勾选任务后可以强制开始。TR 会跳过队列立即启动，QB 会开启强制开始模式。未完成任务会开始下载。等待中仅显示排队任务，做种中包含无人下载的已启动任务，上传中按实时上传速率筛选。辅种标记依据路径或名称和大小匹配，可能误判，移除只删除任务。

## 本地开发

Node.js 22.9+，执行 npm start 后打开 http://127.0.0.1:43127 。本地配置使用 .env。无下载器时展示模拟数据。

