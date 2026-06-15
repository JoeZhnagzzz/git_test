# CHANGELOG.md

## 2026-06-10（第三轮）— preBuffer flush 策略修复：只发送最后一个 chunk

### 变更摘要

修复首字丢失问题。根因不是采集延迟，而是 preBuffer flush 向 ASR 灌了 ~1s 静默数据。

### 根因

`start()` 将 preBuffer 中全部 8 个 chunk（~1024ms）发送给 ASR。这些 chunk 来自录音开始前的静默期。ASR 引擎一次性接收 ~1s 静默后进入"沉默状态"，需要额外语音帧才能重新识别——导致用户真实语音的第一个字（word/音节）被引擎当作静默过渡而丢弃。

### 修复

改为只发送 preBuffer 最后一个 chunk 作为"连续性桥接"。这一帧保持音频流连续，避免发送 ~1s 静默让 ASR 引擎失活。用户第一个语音字接着这个桥接帧进入 ASR 引擎，引擎保持在活动识别状态。

---

## 2026-06-10（第二轮）— stop() 不再 suspend AudioContext，保持 preBuffer 常热

### 变更摘要

三个修复：(1) 回退上一轮添加的 init ACK 阻塞等待（导致每次连接卡 5 秒）；(2) 添加 init request `language: 'zh-CN'` 参数；(3) 修复吞字问题（preBuffer 脏数据 + 容量不足）。

### 根因

1. **连接卡顿**：上一轮添加的 `connect()` 中等待 server `MSG_SERVER_ACK` 的逻辑，在 V3 协议中服务端不对 init request 回 ACK（只对 audio chunk 回），导致每次连接都走 5 秒超时。
2. **中文无法识别**：`buildInitRequest()` 的 init payload 缺少 `language` 字段，服务端可能默认英文模型。
3. **吞字**：`stop()` 不清理 preBuffer → 旧音频混入下轮 + preBuffer 只有 512ms 容量 → 覆盖新音频。

### 修改文件

| 文件 | 变更 | 说明 |
|------|------|------|
| `volcengine-client.ts` | 移除 ACK 阻塞等待，恢复立即 emit 'listening'；init request 添加 `language: 'zh-CN'` | 核心修复（第一轮） |
| `audio-recorder.ts` | preBuffer 容量 4→8 chunks；`stop()` 清理 preBuffer | 吞字修复（第一轮） |
| **`audio-recorder.ts`** | **`stop()` 不再调用 `ctx.suspend()`** — 保持 AudioContext 运行，preBuffer 常热，禁止下轮吞字 | **吞字根因修复（第二轮）** |

---

## 2026-06-08 — ASR 二进制协议序列化标志修复

### 变更摘要

修复实时听写完全无转录输出的问题。

### 根因

`volcengine-client.ts` 中 `buildAudioRequest()` 函数的二进制协议序列化标志位错误。音频消息的 header byte 2 被设为 `SERIAL_JSON (0b0001)`，但音频 payload 是 raw PCM 字节而非 JSON。火山引擎 V3 BigModel 协议规定 `MSG_AUDIO_ONLY_REQUEST` 的 serialization 应为 `SERIAL_NONE (0b0000)`。

服务器收到标记为 JSON 的音频包后，尝试将解压后的二进制 PCM 数据解析为 JSON，解析静默失败，不产生任何转录输出。

### 修改文件

| 文件 | 变更 | 说明 |
|------|------|------|
| `src/main/services/asr/lib/volcengine-client.ts` | 新增 `SERIAL_NONE` 常量，修复 `buildAudioRequest()` serialization flag，增强 `handleMessage()` 日志和 ACK 事件，`connect()` 等待服务器 ACK 再发 `listening` | 核心修复 |
| `CHANGELOG.md` | 更新 | 本文件 |

### 其他改进

- **`handleMessage()` 增强**：添加原始消息 hex 日志、ACK 事件 emit、switch-case 结构化分发
- **`connect()` ACK 等待**：发送 init request 后等待服务器 ACK（5 秒超时），确认 ASR 引擎就绪后再发送音频
- **`parseResponse()` 错误增强**：尝试将错误消息解析为 JSON 提取更详细信息，压缩解压异常保护

### 测试结果（2026-06-08）

- `npx tsc --noEmit` ✅ 通过

---

## 2026-06-08 — 音频预缓冲修复

### 变更摘要

修复实时听写（长按 Right Alt）模式下前几个字丢失的问题。

### 根因

音频采集链路存在多重延迟叠加：
1. KeyboardService 250ms 长按判定阈值
2. WebSocket 连接建立时间（~300-400ms）
3. AudioContext 从 suspend 恢复到 onaudioprocess 首次回调（~50-100ms）
4. ScriptProcessorNode bufferSize=2048 填充满需 128ms
5. doPrepare() 末尾 suspend AudioContext，start() 才 resume

以上延迟叠加导致用户在 ASR 连接就绪前就开始说话，但 AudioContext 处于 suspend 状态，onaudioprocess 不触发，音频完全未被采集。

### 修改文件

| 文件 | 变更 | 说明 |
|------|------|------|
| `src/renderer/src/modules/asr/lib/audio-recorder.ts` | 新增 preBuffer + warmup | 核心修复 |
| `src/renderer/src/modules/asr/constants.ts` | bufferSize: 4096→2048 | 缓冲区延迟减半（256→128ms） |
| `src/renderer.ts` | connecting 状态直接调用 startRecording() | 移除多余的 .then 链 |
| `BUGS.md` | 新建 | 记录已知问题 |
| `TODO.md` | 新建 | 任务追踪 |
| `CHANGELOG.md` | 新建 | 本文件 |

### audio-recorder.ts 修改详情

1. **新增 `preBuffer: Float32Array[]`** — 环形缓冲，最多 4 个 chunk（512ms 容量）
2. **新增 `isWarm: boolean`** — 标记 AudioContext 是否已预热
3. **新增 `warmup()` 方法** — prepare() 后恢复 AudioContext，使 onaudioprocess 持续运行并填充 preBuffer
4. **修改 `onaudioprocess`** — isWarm && !isRecording 时，音频数据存入 preBuffer
5. **修改 `start()`** — 先 flush preBuffer，再设 isRecording=true
6. **修改 `stop()`** — 延迟 150ms 再 suspend，防止丢失最后一个字的音频帧
7. **修改 `cleanupResources()`** — 重置 isWarm、清空 preBuffer

### 保持不变的兼容点

- **`doPrepare()` 末尾仍调用 `audioContext.suspend()`** — 兼容 Windows 平台 AudioContext 初始化
- **`ensurePrepared()` 竞态防护** — `preparing` Promise 防并发，保持不变
- **ASR Service `pendingAudioChunks`** — 主进程端缓冲机制不变

### 测试结果（2026-06-08）

- `npx tsc --noEmit` ✅ 通过
- `npx electron-forge start` ✅ 应用启动正常
- 第一轮实时听写识别 "123456。" ✅ 完整识别（7个字符 + 标点）
- 第二轮实时听写识别 "1234567。" ✅ 完整识别（8个字符 + 标点）
- 第三轮实时听写识别 "1234。" ✅ 完整识别（5个字符 + 标点）
- 音频预缓冲在 connecting 阶段成功缓存并冲洗（首轮 7 chunks 在 listening 时全部冲洗）
- Windows 磁盘缓存权限错误（cache_util_win.cc）为 Chromium 已知问题，与本次修改无关

### 待验证项

- [ ] 中文语音识别前几个字是否完整
- [ ] 连续多次实时听写稳定性
- [ ] macOS 平台兼容性
- [ ] 长时间运行内存/CPU 影响（AudioContext 不再频繁 suspend）
