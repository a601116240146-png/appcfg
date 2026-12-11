# AI 算力 APP —— 部署与使用说明

```
ai-compute/
├── server/                 后端 + 用户端网页 + 管理后台（一个服务全部包含）
│   ├── server.js           后端程序（零第三方依赖，不需要 npm install）
│   ├── public/             用户端手机网页（/）和管理后台（/admin/）
│   ├── test/run-tests.js   自动测试（80 项业务规则）
│   └── data/               运行后自动生成：数据库 app.db + 证件图片 uploads/
└── android/                安卓 APP（WebView 套壳，打开同一个网址）
```

用户端网址：`https://你的域名/`  管理后台：`https://你的域名/admin/`
手机浏览器和安卓 APP 打开的是同一套页面，数据完全同步。

---

## 一、部署服务器（Linux）

1. 安装 Node.js **22.13 或更高**（推荐 Node 22 LTS 或 24）：
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
   sudo apt install -y nodejs
   node -v
   ```
2. 上传 `server` 文件夹到服务器，例如 `/opt/ai-compute/server`。
3. 首次启动（可以指定后台初始密码）：
   ```bash
   cd /opt/ai-compute/server
   ADMIN_PASSWORD='你的后台密码' TRUST_PROXY=1 npm start
   ```
   不指定 `ADMIN_PASSWORD` 时会随机生成，并写入 `data/admin-initial-password.txt`。
4. 用 pm2 常驻后台运行：
   ```bash
   sudo npm i -g pm2
   TRUST_PROXY=1 pm2 start "npm start" --name ai-compute
   pm2 save && pm2 startup
   ```
5. 配置 Nginx + HTTPS（**必须配 TRUST_PROXY=1，否则拿不到用户真实 IP，同IP限制会失效**）：
   ```nginx
   server {
       server_name your-domain.com;
       client_max_body_size 200m;         # 证件图片和 APK 安装包上传
       location / {
           proxy_pass http://127.0.0.1:3000;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $remote_addr;   # 用 $remote_addr 覆盖，防止用户伪造 IP
       }
   }
   ```
   然后 `sudo certbot --nginx -d your-domain.com` 申请免费证书。
   如果前面还套了 Cloudflare，把 `$remote_addr` 改为 `$http_cf_connecting_ip`。

环境变量：`PORT`（默认 3000）、`HOST`、`DATA_DIR`（数据目录）、`TRUST_PROXY`、`ADMIN_PASSWORD`（仅首次生效）。

**备份**：定期备份 `data/` 整个文件夹（数据库 + 证件图片）。

---

## 二、打包安卓 APK 并提供下载

用户有两种使用方式，数据完全相同：
- **网页**：手机浏览器直接打开 `https://你的域名/`
- **APP**：在网页的登录页或“我的”页面点“下载 APP”，安装 APK（只在安卓浏览器中显示，APP 内和苹果手机不显示）

### 第 1 步：打包 APK（二选一）

签名文件 `release.jks` 和密码在单独的“签名文件”压缩包里。**以后每个新版本都必须用同一个签名**，否则用户无法覆盖升级，请务必备份。

**方法 A：GitHub 云端打包（推荐，电脑不用装任何软件）**
1. 注册 GitHub，新建一个 **Private（私有）** 仓库，把 `ai-compute` 文件夹里的全部内容上传进去。`.gitignore` 已设置好，签名文件不会被上传。
2. 仓库页面 → Settings → Secrets and variables → Actions → New repository secret，添加 4 个：
   | 名称 | 值 |
   |---|---|
   | `KEYSTORE_BASE64` | `release.jks.base64.txt` 里的全部内容 |
   | `KEYSTORE_PASSWORD` | 签名信息里的密码 |
   | `KEY_ALIAS` | `aicompute` |
   | `KEY_PASSWORD` | 签名信息里的密码 |
3. 仓库页面 → Actions → **Build APK** → Run workflow，填写服务器网址（如 `https://你的域名/`）、版本号，点运行。
4. 约 5 分钟后，在这次运行的页面底部 Artifacts 下载 zip，解压得到 APK。

**方法 B：Android Studio 本地打包**
1. 安装 Android Studio，打开 `android` 文件夹，等待同步完成。
2. 把 `release.jks` 放进 `android/app/`，在 `android/gradle.properties` 里修改并添加：
   ```properties
   SERVER_URL=https://你的域名/
   KEYSTORE_FILE=release.jks
   KEYSTORE_PASSWORD=签名信息里的密码
   KEY_ALIAS=aicompute
   KEY_PASSWORD=签名信息里的密码
   ```
3. 菜单 Build → Build App Bundle(s) / APK(s) → Build APK(s)，或在终端运行 `./gradlew assembleRelease`。
   APK 在 `android/app/build/outputs/apk/release/app-release.apk`。

### 第 2 步：上传到服务器
后台 → 系统设置 → **APP 安装包（APK）** → 上传 / 替换 APK。上传后用户端会立刻出现下载按钮，下载地址固定为 `https://你的域名/download/app.apk`。

### 发布新版本
把版本序号（`VERSION_CODE`）加 1、版本号改成新的，然后重新打包，到后台上传替换。用户下载后直接覆盖安装，登录状态会保留。

### 用户安装提示
安卓第一次安装网页下载的 APK 时，系统会提示“允许安装未知来源应用”，用户点允许即可。这是安卓对所有非应用商店 APP 的正常提示。

APP 已处理：证件上传（相册 + 拍照）、客服链接自动跳转 Telegram（没装则用浏览器打开 t.me）、一键复制邀请码、返回键、断网重试页。

### 远程配置：换域名不用重新打包
APK 不再写死域名。它启动时会去一个**固定的公开配置地址**读取"当前该用哪个域名"，所以以后换域名只改配置文件、不用重新打 APK。

一次性设置：
1. 在 GitHub 新建一个 **Public（公开）** 仓库，名字叫 `appcfg`。
2. 在里面新建文件 `app.json`，内容填：
   ```json
   {"url":"https://aiaoapp.com/"}
   ```
3. 它的 raw 地址就是：`https://raw.githubusercontent.com/<你的用户名>/appcfg/main/app.json`，已经填进 `android/gradle.properties` 的 `CONFIG_URL`。

以后换域名：只需编辑 `appcfg` 仓库里的 `app.json`，把 url 改成新域名，保存。所有用户**下次打开 APP 就自动连到新域名**，不用重新打包、不用让用户重装。
（配置读取失败时，APP 会用上次成功的域名或内置的 `SERVER_URL` 兜底。）

---

## 三、业务规则说明

| 规则 | 实现 |
|---|---|
| 算力 | 基础每小时 1 点，每有效邀请 1 人 +1 点/小时，最多 10 人（最高 11 点/小时） |
| 运行 | 点击“开始”后在服务器计时，关闭 APP 也照常计算。每次运行时长后台可设（默认 24 小时，到时需再点开始；设 0 表示点一次永久运行） |
| 注册 | 只需账号密码，邀请码选填；注册时自动生成 8 位邀请码 |
| 同 IP | 同一 IP 最多注册 3 个（后台可改）；后台用户名和 IP 标红，可筛选“仅看同IP用户”，有“同IP分析”页可一键封禁整组 |
| 证件 | 姓名 + 证件号 + 正反面照片；后台通过后才能提现；**同一证件号只能用于一个账户** |
| 提现 | 第 1 次最多 1 天算力（24 × 当前每小时算力）；第 2 次需共邀请 2 人；第 3 次需共 5 人；第 4 次起需共 10 人；邀请满 10 人后无任何限制 |
| 提现流程 | 申请时冻结扣除算力 → 后台响铃 + 浏览器通知 → 线下打款后点“通过”；点“拒绝”自动退回算力，且不计入提现次数；同时只能有一笔待审核 |
| 封禁 | 停止算力、自动驳回待审核提现、强制下线、不能登录；其邀请人的算力相应减少 |
| 语言 | 西班牙语（默认）、葡萄牙语、俄语、英语；后台可改默认语言，用户可在右上角自己切换 |
| 客服 | 后台填写 Telegram 用户名或链接，用户在“我的 → 客服”点击自动跳转 |
| 货币与汇率 | 后台“系统设置 → 提现货币与兑换比例”可添加多种货币（代码、符号如 $ / R$ / ₽、1 点算力 = 多少该货币），随时修改立即生效；用户提现时选择货币，看到实时比例和预估金额；已提交的提现锁定提交时的比例；后台列表显示比例和应付金额 |

“有效邀请”= 用邀请码注册且未被封禁的用户。

---

## 四、运行测试

```bash
cd server && npm test
```
会启动一个临时服务器，自动跑完注册、同IP、离线计时、邀请加成、证件、提现阶梯、封禁、后台设置等 80 项检查。
