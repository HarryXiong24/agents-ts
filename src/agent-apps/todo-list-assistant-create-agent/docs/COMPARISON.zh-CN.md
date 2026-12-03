# 学习 createAgent 实现

[English](COMPARISON.md) | 简体中文 · [用法](../README.zh-CN.md)

这是一个用于对照的独立实现，不是新的编号学习版本，也不是对 `../todo-list-assistant-agent`
手工图的原地替换。

## 变化了什么

| 职责           | 手工 LangGraph 应用                         | 本应用                                                     |
| -------------- | ------------------------------------------- | ---------------------------------------------------------- |
| ReAct 循环     | `StateGraph`、节点、条件边                  | 由 `createAgent` 构建                                      |
| 固定资源       | 节点构造函数                                | 中间件和工具工厂                                           |
| 动态已存上下文 | 模型节点                                    | `contextMiddleware` 的 `wrapModelCall`                     |
| 工具执行日志   | 在工具节点内组合的包装                      | `toolExecutionMiddleware` 的 `wrapToolCall`                |
| 审批           | 自定义 `interrupt` 和 `{ approved }` 续跑值 | `humanInTheLoopMiddleware` 及其 `decisions` 格式           |
| 压缩           | 摘要节点和 `summary` 字段；保留轮次         | `summarizationMiddleware`；摘要消息；保留消息条数          |
| 结构化草案     | 专门的草案节点                              | return-direct 工具加 `afterAgent` 展示                     |
| 预算           | 模型节点和工具节点中的计数                  | `turnControlMiddleware` 的 `wrapModelCall` 与 `afterModel` |
| 持久工具历史   | 工具节点返回记录                            | 历史钩子把 ToolMessage 收集进 State                        |
| 工具顺序       | 多个调用依次作为检查点 task 执行            | 每次模型回复只放行一个调用                                 |
| 技能           | 模型节点上下文、工具节点提交激活            | `skillsMiddleware` 加 `load_skill` 返回的 `Command`        |
| MCP 工具       | 在工具节点内判断审批                        | 同样的包装；名称加入 HITL 的 `interruptOn`                 |

`createAgent` 返回的仍是 LangGraph 图（可通过 `agent.graph` 访问）。检查点、`thread_id`、
`Command({ resume })`、消息 reducer 和 `ToolRuntime` 注入都照样适用。这里没有 `nodes/` 目录，
因为节点归工厂所有；每个中间件工厂把一种职责的钩子放在一起。

## 控制流

以下是概念流程，不是注册的节点名：

```mermaid
flowchart TD
    U[终端输入并重置计数] --> B[收集工具历史]
    B --> S[内置摘要检查]
    S --> W[wrapModelCall 中检查模型调用上限]
    W -->|达到上限| Q[固定停止回复]
    W --> M[主模型，带最新待办、草案和技能上下文]
    M --> C[计数并放行一个工具请求]
    C -->|普通回复| E[结束]
    C -->|预算内的多个请求| R[拒绝整批；跳回模型]
    R --> W
    C -->|超出预算| Q
    Q --> E
    C -->|受保护工具| H[内置 HITL 中断]
    H -->|批准| T[带观察的工具执行]
    H -->|拒绝| X[拒绝的 ToolMessage；跳回模型]
    X --> W
    C -->|不受保护工具| T
    T -->|普通结果| B
    T -->|草案 Command 与 returnDirect| D[一条准备好的提案回复]
    D --> E
    E --> F[收集最终工具历史并保存 State]
```

## 与 LangChain Python 的差异

上述行为与 Python 应用一致。LangChain JS 1.x 有五处不同，代码都做了处理并有测试覆盖：

1. **`jumpTo: "model"` 会跳过 `beforeModel`。** JS 中跳到模型会直接进入模型节点。因此
   模型调用上限放在包住每次模型请求的 `turnControlMiddleware.wrapModelCall` 中，而不是
   `beforeModel` 钩子。历史收集不受影响，因为它在 `afterAgent` 中也会运行。
2. **`returnDirect` 只对非错误的工具结果生效。** Python 中 return-direct 工具无论状态都会
   结束循环。所以候选草案被拒绝时，草案工具仍以 `success` 状态完成调用，失败由
   `todo_draft: null` 和回复文本表达。草案参数无效属于输入错误，会回到模型让它修正。
3. **钩子节点会写回其中间件声明的所有字段。** JS 钩子节点返回
   `{ ...声明的字段, ...钩子结果 }`。如果声明了某个 reducer 字段却不在钩子结果中返回，
   就会把它的整个值再追加一遍。因此每个中间件只声明自己读写的字段（`agent/state.ts` 中的
   `TurnControlState`、`HistoryState` 等），而 `createAgent` 接收完整的 `AgentState`。
4. **`agent.invoke()` 会重新提交已保存的 State。** 配置了中间件时，JS 的 `invoke` 会把
   检查点中的值和新输入一起发送，reducer 会再次收到已有的值。`tool_history` reducer 会跳过
   完全相同的重复记录（每条记录带毫秒级时间戳）；`active_skills` reducer 本身就是幂等的。
5. **摘要消息复用了 ID。** JS 摘要器会清空消息，再插入一条摘要消息，它带着第一条被删除
   消息的 ID，并以 `additional_kwargs.lc_source = "summarization"` 标记。终端根据这个
   标记以及被删除的 ID 判断是否发生了压缩。

另外：JS 中 `ReactAgent.getState()` 是内部方法，所以终端通过 `agent.graph.getState(config)`
读取状态；`createAgent` 会把 `AIMessage.name` 设为 Agent 名，所以上限回复通过
`additional_kwargs` 标记。

## 可以尝试

- 一句话要求保存两条待办，观察第一批被拒绝后模型改为逐个调用。
- 拒绝一次删除，再询问运行过哪些工具：拒绝记录在历史中。
- 对照 `agent/agent.ts` 与 `../todo-list-assistant-agent/agent/graph.ts`：同样的行为，
  一个用中间件表达，一个用节点和边表达。
