# 本地键值存储 API · CHG-0006

同源 UTF-8 JSON。写入与回滚只接受 application/json，可附 charset=UTF-8。其他媒体类型、非 UTF-8 字节、孤立代理码、无效 JSON 均返回 422。只支持表中参数，禁止重复字段、重复查询参数及额外字段。机器定义见运行中的 /openapi.json。

## 数据格式

- key 为非空、非纯空白的单行 Unicode 字符串，区分大小写，保留首尾空格，不含 NUL、CR、LF。查询参数经 URLSearchParams 编码。value 是任意有效 Unicode 字符串，允许空串和换行。拒绝数字、布尔、数组、对象及 null。
- version 为 0 至 9007199254740991 的 JSON 整数。0 永远代表空库。成功写入（包括同值）或删除各分配一个严格递增版本。回滚后不复用编号，版本可能有空缺。
- 摘要 Change 为 `{"version":1,"key":"a","operation":"put","timestamp":"2026-12-27T10:00:00+00:00"}`。时间是 ISO 8601 UTC。操作为 put 或 delete。
- 记录 Entry 是 Change 加 `"value":"内容"`，put 为写入的新值，delete 为删除前的值。删除后当前键缺失。

## 路由

| 方法与路径 | 请求 | 200 响应 |
| --- | --- | --- |
| GET /health | 无 | `{"status":"ok"}`，进程存活 |
| GET /api/store | 无 | `{"version":0,"items":[],"changes":[]}`，同一快照的头版本、每个存活键的最新 Entry（最近在前）、全部 Change（版本降序，不含 v0） |
| POST /api/keys | `{"key":"a","value":"内容"}` | 新增或覆盖后的 Entry |
| GET /api/keys?key=a | 单一 key | 当前 Entry，缺失或已删返回 404 |
| DELETE /api/keys?key=a | 单一 key | 删除 Entry，缺失返回 404，不分配版本 |
| GET /api/history?key=a | 单一 key | `{"entries":[]}`，该键所有保留的 Entry 按版本升序，含删除和重建，从未出现返回空数组 |
| POST /api/rollback | `{"version":1,"expected_version":3}`，expected_version 可省略，传入时须为合法非空版本号 | `{"version":1}`，恢复全库并永久移除更大版本的记录。允许当前版，操作不新增版本 |

## 错误与重试

统一返回 `{"error":{"code":"VERSION_NOT_FOUND","message":"指定的版本不存在"}}`。失败不产生新版本。客户端按 code 判断，message 供显示。

| HTTP | code | 含义与处理 |
| --- | --- | --- |
| 422 | INVALID_ARGUMENT | 参数、类型、范围或 JSON 有误，按提示修正 |
| 404 | KEY_NOT_FOUND | 键不存在或已删除，仍可查历史 |
| 404 | VERSION_NOT_FOUND | 目标从未存在或已被截断，刷新后重选 |
| 409 | VERSION_CONFLICT | expected_version 与当前版本不符，刷新并重新确认 |
| 503 | STORAGE_ERROR | 存储不可用，检查磁盘、文件权限和完整性。仅缺文件时初始化，已有空文件或损坏文件保持原样 |

写入非幂等。连接中断后先刷新读取现状核实，禁止直接重提。冲突或刷新失败时废弃旧确认，刷新成功后重新选择。全库回滚不可撤销。
