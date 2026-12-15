# bit远程助手 V3.1

面向手机浏览器的 qBittorrent 和 Transmission 多下载器管理工具。支持实时流量、跨页选择、添加种子、批量控制、辅种提醒和任务详情。

## Docker Compose 安装

准备一台支持 Docker Compose 的 NAS 或服务器。助手连接已有的 qBittorrent 或 Transmission，下载文件由对应下载器保存。宿主机无需安装 Node.js。

### 1. 下载完整项目

[下载完整源码 ZIP](https://github.com/Swear1207/bit-remote/archive/refs/heads/main.zip) 并解压。也可以在终端执行以下命令。

```bash
git clone https://github.com/Swear1207/bit-remote.git
cd bit-remote
```

**首次安装请使用完整源码。** 仓库内的 `bit-remote-multi-v3.1.zip` 是已有用户的升级包。下面的 Compose 使用官方 Node 镜像，从本地目录加载程序，单独复制 YAML 无法启动。

### 2. 创建登录配置

在 `compose.yaml` 旁新建纯文本文件 `config.env`，填入以下内容。启动前请将示例文字换成自己的长随机密码。也可以复制 [.env.example](.env.example) 为 `config.env` 后填写。

```dotenv
BIT_PASSWORD='请替换为自己的随机密码'
```

这是助手的网页登录密码。下载器账号密码稍后在网页中填写。请勿将 `config.env` 上传到 GitHub。

确认项目目录至少包含以下文件，尤其注意解压后是否多了一层文件夹。

```text
bit-remote-main/
├── compose.yaml
├── config.env
├── server.mjs
├── clients.mjs
└── public/
    ├── index.html
    ├── app.js
    ├── style.css
    └── icon.svg
```

### 3. Docker Compose 代码

源码已包含 [compose.yaml](compose.yaml)。如果 NAS 要求手动输入，请将项目路径选为上一步的源码目录，复制以下完整配置。端口冲突时只修改 `ports` 中冒号左边的数字，例如 `"43128:43127"`。

```yaml
services:
  bit-remote:
    image: node:22-alpine
    working_dir: /app
    command: ["node", "server.mjs"]
    user: "node"
    restart: unless-stopped
    read_only: true
    cap_drop: [ALL]
    security_opt:
      - no-new-privileges:true
    env_file:
      - ./config.env
    environment:
      HOST: "0.0.0.0"
      PORT: "43127"
      DATA_DIR: /home/node/data
    volumes:
      - ./server.mjs:/app/server.mjs:ro
      - ./clients.mjs:/app/clients.mjs:ro
      - bit-data:/home/node
      - ./public:/app/public:ro
    ports:
      - "43127:43127"
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:43127/').then(r=>process.exit(r.status===401?0:1))"]
      interval: 30s
      timeout: 5s
      retries: 3
volumes:
  bit-data:
```

### 4. 启动服务

**飞牛 fnOS** 打开 Docker → Compose → 新增项目，项目名填写 `bit-remote`。用文件夹选择器选中含有 `compose.yaml` 的目录，使用已有配置文件并启动。首次启动需要拉取 `node:22-alpine`。

**命令行** 在含有 `compose.yaml` 的目录执行以下命令。

```bash
docker compose config --quiet
docker compose up -d
docker compose ps
```

### 5. 登录并添加下载器

手机连接同一局域网，打开 `http://NAS的局域网IP:43127`。例如 NAS 地址为 `192.168.1.20` 时，访问 `http://192.168.1.20:43127`。用户名固定为 `bit`，密码使用刚才设置的 `BIT_PASSWORD`。

首次进入显示演示模式。点击底部 **下载器**，填写名称、类型、服务地址和下载器账号密码。保存后检查在线状态，可重复添加多台。

| 下载器 | 地址示例 | 需要开启的服务 |
| --- | --- | --- |
| qBittorrent | `http://192.168.1.20:8080` | Web UI |
| Transmission | `http://192.168.1.20:9091` | RPC 远程访问 |

按实际地址和端口填写。助手容器中的 `127.0.0.1` 指向容器自身。同一 NAS 上的下载器可填写 NAS 局域网 IP 和下载器对外映射的端口。保存路径使用下载器内部能访问的路径。

外网访问建议在 HTTPS 反向代理中使用独立子域名，将根路径转发到助手的 HTTP 地址，保留 `Authorization` 和 `WWW-Authenticate` 头。

## 升级与排错

- **升级包覆盖**：停止容器，将升级包中 `bit-remote-multi` 下的文件合并到原项目目录，覆盖同名程序文件，再启动容器。保留原项目名、`config.env` 和 `bit-data` 数据卷。卷中的 `data/devices.json` 含下载器凭据，备份时请妥善保管。
- **修改登录密码**：编辑 `config.env` 后重新创建容器，可执行 `docker compose up -d --force-recreate`。
- **启动失败**：执行 `docker compose logs --tail=80 bit-remote`。找不到模块时检查项目目录和挂载路径。提示缺少密码时检查 `config.env` 文件名及 `BIT_PASSWORD` 是否为空。
- **下载器离线**：核对 Web UI 或 RPC 端口、账号密码，并检查下载器是否允许助手容器所在网络访问。

## 使用说明

勾选任务后可以强制开始。TR 会跳过队列立即启动，QB 会开启强制开始模式。未完成任务会开始下载。等待中仅显示排队任务，做种中包含无人下载的已启动任务，上传中按实时上传速率筛选。辅种标记依据路径或名称和大小匹配，可能误判，移除只删除任务。

## 本地开发

Node.js 22.9+，执行 npm start 后打开 http://127.0.0.1:43127 。本地配置使用 .env。无下载器时展示模拟数据。
