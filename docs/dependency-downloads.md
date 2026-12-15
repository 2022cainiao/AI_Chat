# 项目下载清单

为本项目实际下载的任何外部内容都要在这里登记。范围包括直接及新增的间接依赖、临时工具、安装包、素材、样例数据，以及本地脚本或 GitHub Actions 自动下载的内容。记录名称、版本或日期、来源、用途、保存位置和后续能否清理。批量依赖可以引用对应的 `package-lock.json`，其他批量下载可以引用逐项清单。

## 已登记内容

Expo 58.1.3、`expo-file-system` 58.0.18 及相应间接依赖用于修复 `v0.2.7` 发布时的 Expo 兼容性检查。2026-12-15 通过 npm 获取依赖元数据并更新 `package-lock.json`。本机 npm 缓存可清理，正式构建按锁文件安装。

| 名称 | 版本 | 来源 | 用途 | 保存位置 | 后续处理 |
| --- | --- | --- | --- | --- | --- |
| `expo-system-ui` 及锁文件中的配套依赖 | 58.0.7，2026-12-15 | npm，见 `package-lock.json` | Android 跟随系统外观，更新窗口底色 | `node_modules/expo-system-ui`、本机 npm 缓存 | 保留运行依赖，缓存可清理 |
| React Native 补丁及随版本更新的依赖 | 0.88.2，依赖详见锁文件，2026-12-11 | npm | 对齐 Expo 版本检查要求，构建 Android 0.2.4 | `node_modules`、本机临时目录中的 `aichat-npm` 缓存 | 运行依赖由锁文件管理，缓存可重新下载 |
| `css-what` | 8.1.0，2026-12-11 | npm，见 `package-lock.json` | 修补 `react-native-svg` 间接依赖的 CSS 解析与序列化漏洞 | `node_modules`、本机临时目录中的 `aichat-npm` 缓存 | 运行依赖由锁文件管理，缓存可重新下载 |
| Expo SDK 与原生模块补丁 | 58.1.2、`expo-file-system` 58.0.17、`expo-secure-store` 58.0.4、`expo-status-bar` 58.0.6，2026-12-09 | npm，版本及完整性见 `package-lock.json` | 对齐 Expo 58.1.2 官方兼容版本，修复 `expo install --check` 对四项 SDK 模块的检查失败 | `node_modules`、本机 npm 缓存 `aichat-npm` | 保留，应用运行与构建依赖。安装缓存可重新下载 |
| Expo SDK 补丁的间接依赖 | 2026-12-09，按更新后的 `package-lock.json` 锁定，含 Expo CLI、Babel、Metro 及平台可选包 | npm，版本及来源见 `package-lock.json` | 支持 Expo 58.1.2 并同步解析兼容的间接更新 | `node_modules`、本机 npm 缓存 `aichat-npm` | 由 npm 按锁文件管理。安装缓存可重新下载 |
| `expo-sharing` | 58.0.24 | npm，见 `package-lock.json` | 通过 Android 与 iOS 系统分享菜单导出备份 ZIP | `node_modules/expo-sharing` | 保留，备份功能运行依赖 |
| `expo-clipboard` | 58.0.4，2026-12-05 | npm，见 `package-lock.json` | 在 Android 与 iOS 将整条模型回复写入系统剪贴板 | `node_modules/expo-clipboard`、本机 npm 缓存 | 保留，复制功能的运行依赖。npm 缓存可重新下载 |
| `expo-application` | 58.1.2，2026-12-08 | npm，见 `package-lock.json` | 读取 Android 已安装包的原生版本号与应用 ID，供手动检查更新使用 | `node_modules/expo-application`、本机临时 npm 缓存 `aichat-npm` | 保留，检查更新的运行依赖。npm 缓存可重新下载 |
| `expo-splash-screen` | 58.0.15，2026-12-08 | npm，见 `package-lock.json` | 保持原生启动画面直到聊天界面完成首次布局 | `node_modules/expo-splash-screen`、本机临时 npm 缓存 `aichat-npm` | 保留，原生启动依赖。npm 缓存可重新下载 |
| `fflate` | 0.8.3 | npm，见 `package-lock.json` | 生成和校验 ZIP 备份归档 | `node_modules/fflate` | 保留，备份格式运行依赖 |
| `@types/node` | 26.6.11 | npm，见 `package-lock.json` | 为 `node:test` 自动化测试提供 TypeScript 类型 | `node_modules/@types/node` | 保留，开发时类型检查依赖 |
| `tsx` | 4.20.6 | npm，由 CI 的 `npx --yes` 获取 | 运行 TypeScript 自动化测试 | GitHub runner 的 npm 缓存 | 临时，由 runner 回收 |
| `actions/checkout` | `v4` | GitHub Actions，基线提交 `15790bb` | 在 CI 检出仓库 | GitHub runner 的 Actions 工作目录 | 临时，由 runner 回收 |
| `actions/setup-node` | `v4` | GitHub Actions，基线提交 `15790bb` | 为 CI 配置 Node.js 22 和 npm 缓存 | GitHub runner 的 Actions 工作目录 | 临时，由 runner 回收 |

## 下次 CI 运行将由 GitHub 托管执行器获取

| 名称 | 版本 | 来源 | 用途 | 保存位置 | 后续处理 |
| --- | --- | --- | --- | --- | --- |
| `actions/checkout` | `v7.0.1` | [GitHub Releases](https://github.com/actions/checkout/releases/tag/v7.0.1)，工作流固定完整提交 SHA | 用 Node.js 24 运行 checkout Action | GitHub runner 的 Actions 工作目录 | 临时，由 runner 回收 |
| `actions/setup-node` | `v7.2.0` | [GitHub Releases](https://github.com/actions/setup-node/releases/tag/v7.2.0)，工作流固定完整提交 SHA | 用 Node.js 24 运行 setup Action，为项目配置 Node.js 22 和 npm 缓存 | GitHub runner 的 Actions 工作目录 | 临时，由 runner 回收 |

## Android APK 构建

| 名称 | 版本 | 来源 | 用途 | 保存位置 | 后续处理 |
| --- | --- | --- | --- | --- | --- |
| `actions/upload-artifact` | `v7.0.2` | [GitHub Releases](https://github.com/actions/upload-artifact/releases/tag/v7.0.2)，工作流固定完整提交 SHA | 上传 APK 与校验值 | GitHub runner 的 Actions 工作目录 | 临时，由 runner 回收 |
| `actions/download-artifact` | `v8.0.2`，下次正式签名构建时获取 | [GitHub Releases](https://github.com/actions/download-artifact/releases/tag/v8.0.2)，工作流固定完整提交 SHA | 在正式签名任务中读取同一次构建生成的 APK | GitHub runner 的 Actions 工作目录 | 临时，由 runner 回收 |
| `libsodium-wrappers`、`libsodium` | 0.7.15、0.7.16，2026-12-08 | npm，版本见临时工具目录的 `package-lock.json` | 首次设置发布密钥时，在本机加密写入 GitHub Actions 的签名 Secrets | 本机临时目录 `aichat-release-secret-tools`、临时 npm 缓存 `aichat-npm` | 配置完成后可清理，正式签名密钥另行保管 |
| Android SDK Platform、Build Tools、NDK、CMake | 37、37.0.0、27.1.12297006、3.22.1 | Google Android SDK 仓库，由 `sdkmanager` 按需获取 | 编译原生 APK、验证签名与包信息 | GitHub runner 的 Android SDK 目录 | 临时，由 runner 回收 |
| Gradle 和原生依赖 | Gradle 9.4.1、AGP 9.2.1；其余按 Expo 58 模板与已锁定的 React Native 及 Expo 包解析 | Gradle 分发站、Google Maven、Maven Central，解析配置见原生构建日志与依赖目录 | 编译 Android 原生代码与打包 | GitHub runner 的 Gradle 缓存 | 临时，由 runner 回收 |
| AI Chat Android 安装包 | 0.1.0，应用提交 `a642cf6`，2026-12-02 | [GitHub Actions #46846981561](https://github.com/2022cainiao/AI_Chat/actions/runs/46846981561) | 安卓真机安装与回归 | `maintenance/android-builds/AI-Chat-0.1.0-a642cf6-android-preview.apk` | APK 保留至真机回归完成，下载用 ZIP 校验后已清理 |
| AI Chat 正式签名 APK、校验文件与产物 ZIP | 0.2.1，应用提交 `42db6e4`，2026-12-08 | [GitHub Actions #48070772800](https://github.com/2022cainiao/AI_Chat/actions/runs/48070772800) | 核对 SHA-256 并上传 [GitHub Release v0.2.1](https://github.com/2022cainiao/AI_Chat/releases/tag/v0.2.1) | 本机临时目录 `aichat-v021-release-a2cb9710768b4d2b969fd41db6cf4a97` | 已核验发布副本，本机临时文件可清理 |
| AI Chat 正式签名 APK、校验文件与产物 ZIP | 0.2.2，应用提交 `119915d`，2026-12-09 | [GitHub Actions #48230504857](https://github.com/2022cainiao/AI_Chat/actions/runs/48230504857) | 核对 SHA-256 并上传 [GitHub Release v0.2.2](https://github.com/2022cainiao/AI_Chat/releases/tag/v0.2.2) | GitHub Release 资产；本机临时目录 `aichat-v022-publish-*` | APK 与校验文件在线发布 |

## 清理方法

- 只有确认不再使用备份功能后，才能通过 `npm uninstall expo-sharing fflate` 移除运行依赖。
- `@types/node` 与测试文件仍在时不要移除。移除测试后再运行 `npm uninstall --save-dev @types/node`。
- `tsx` 不在 `package.json` 中，不需要本机卸载。若以后测试改用其他 runner，从 `package.json` 的 `test` 脚本和 GitHub Actions 配置中去掉即可。
