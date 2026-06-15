# TODO.md

## 2026-06-10 - 吞字根因修复：禁止 AudioContext suspend

- [x] `audio-recorder.ts` `stop()` 移除 `ctx.suspend()` 调用，保持 preBuffer 常热 (2026-06-10)
- [x] 类型检查通过 (`npx tsc --noEmit`)

## 2026-06-10 - ACK 阻塞回退 + 中文语言支持 + 吞字修复

- [x] 回退 `volcengine-client.ts` ACK 阻塞等待逻辑，恢复立即 emit 'listening' (2026-06-10)
- [x] init request 添加 `language: 'zh-CN'` 参数 (2026-06-10)
- [x] `audio-recorder.ts` preBuffer 容量 4→8 chunks (2026-06-10)
- [x] `audio-recorder.ts` `stop()` 清理 preBuffer 防止脏数据 (2026-06-10)
- [x] 类型检查通过 (`npx tsc --noEmit`)

## 2026-06-08 - ASR 二进制协议序列化标志修复

- [x] `volcengine-client.ts` 新增 `SERIAL_NONE` 常量 (2026-06-08)
- [x] `buildAudioRequest()` serialization 从 `SERIAL_JSON` 改为 `SERIAL_NONE` (2026-06-08)
- [x] `handleMessage()` 增强诊断日志和 ACK 事件 (2026-06-08)
- [x] `parseResponse()` 增强错误 JSON 提取 (2026-06-08)
- [x] 类型检查通过 (`npx tsc --noEmit`)

## 2026-06-08 - 音频预缓冲修复

- [x] 修改 `src/renderer/src/modules/asr/lib/audio-recorder.ts` — 新增预缓冲机制 (2026-06-08)
- [x] 修改 `src/renderer.ts` — 优化 'connecting' 状态处理 (已在之前的修改中完成)
- [x] 类型检查通过 (`npx tsc --noEmit`)
- [x] 实际测试验证 (`npx electron-forge start`) (2026-06-08，3轮测试均完整识别)
- [x] 修复 stop() 时最后字符丢失问题（已添加 150ms 延迟、已验证）(2026-06-08)

## 待验证

- [ ] 中文语音识别准确率（真机测试）
- [ ] 连续多次实时听写稳定性
- [ ] macOS 平台兼容性

## 未来计划

- [ ] 支持用户自定义长按判定时长
- [ ] 音频录制性能优化（使用 AudioWorklet 替代 ScriptProcessorNode）
- [ ] Windows 平台集成测试自动化
