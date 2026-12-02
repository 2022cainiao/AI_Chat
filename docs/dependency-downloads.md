# 项目下载清单

为本项目实际下载的任何外部内容都要在这里登记。范围包括直接及新增的间接依赖、临时工具、安装包、素材、样例数据，以及本地脚本或 GitHub Actions 自动下载的内容。记录名称、版本或日期、来源、用途、保存位置和后续能否清理。批量依赖可以引用对应的 `package-lock.json`，其他批量下载可以引用逐项清单。

## 已登记内容

| 名称 | 版本 | 来源 | 用途 | 保存位置 | 后续处理 |
| --- | --- | --- | --- | --- | --- |
| `expo-sharing` | 58.0.24 | npm，见 `package-lock.json` | 通过 Android 与 iOS 系统分享菜单导出备份 ZIP | `node_modules/expo-sharing` | 保留，备份功能运行依赖 |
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

## 清理方法

- 只有确认不再使用备份功能后，才能通过 `npm uninstall expo-sharing fflate` 移除运行依赖。
- `@types/node` 与测试文件仍在时不要移除。移除测试后再运行 `npm uninstall --save-dev @types/node`。
- `tsx` 不在 `package.json` 中，不需要本机卸载。若以后测试改用其他 runner，从 `package.json` 的 `test` 脚本和 GitHub Actions 配置中去掉即可。
