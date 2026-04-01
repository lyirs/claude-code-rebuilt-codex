import { APIUserAbortError } from '@anthropic-ai/sdk'
import type { BetaContentBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type {
  ContentBlockParam,
  ToolResultBlockParam,
} from '@anthropic-ai/sdk/resources/index.mjs'
import { randomUUID } from 'crypto'
import {
  getLastApiCompletionTimestamp,
  setLastApiCompletionTimestamp,
} from '../../bootstrap/state.js'
import type { QuerySource } from '../../constants/querySource.js'
import type { ToolPermissionContext, Tools } from '../../Tool.js'
import type {
  AssistantMessage,
  Message,
  StreamEvent,
  SystemAPIErrorMessage,
} from '../../types/message.js'
import { toolToAPISchema } from '../../utils/api.js'
import { getUserAgent } from '../../utils/http.js'
import { normalizeMessagesForAPI } from '../../utils/messages.js'
import { normalizeModelStringForAPI } from '../../utils/model/model.js'
import { getProxyFetchOptions } from '../../utils/proxy.js'
import type { SystemPrompt } from '../../utils/systemPromptType.js'
import type { ThinkingConfig } from '../../utils/thinking.js'
import type { AgentDefinition } from '../../tools/AgentTool/loadAgentsDir.js'
import {
  logEvent,
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
} from '../analytics/index.js'

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_OPENAI_MODEL = 'gpt-5-codex'

type OpenAIQueryOptions = {
  getToolPermissionContext: () => Promise<ToolPermissionContext>
  model: string
  toolChoice?: { type?: string; name?: string }
  isNonInteractiveSession: boolean
  querySource: QuerySource
  agents: AgentDefinition[]
  allowedAgentTypes?: string[]
  hasAppendSystemPrompt: boolean
}

type OpenAIRequestMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | Array<Record<string, unknown>> | null
  tool_call_id?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: {
      name: string
      arguments: string
    }
  }>
}

type OpenAITool = {
  type: 'function'
  function: {
    name: string
    description?: string
    parameters: Record<string, unknown>
    strict?: boolean
  }
}

type OpenAIUsage = {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: {
    cached_tokens?: number
  }
}

type OpenAIResponse = {
  id?: string
  model?: string
  usage?: OpenAIUsage
  choices?: Array<{
    finish_reason?: string | null
    message?: {
      role?: 'assistant'
      content?: string | null
      tool_calls?: Array<{
        id?: string
        type?: 'function'
        function?: {
          name?: string
          arguments?: string
        }
      }>
    }
  }>
}

type OpenAISideQueryParams = {
  model: string
  systemBlocks: Array<{ type: 'text'; text: string }>
  messages: Array<{
    role: 'user' | 'assistant'
    content: string | ContentBlockParam[]
  }>
  tools?: Array<{
    name?: string
    description?: string
    input_schema?: Record<string, unknown>
    strict?: boolean
  }>
  tool_choice?: { type?: string; name?: string }
  output_format?: {
    type?: string
    schema?: Record<string, unknown>
  }
  max_tokens?: number
  maxRetries?: number
  signal?: AbortSignal
  temperature?: number
  stop_sequences?: string[]
  querySource: QuerySource
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseHeaderEnv(
  value: string | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {}
  if (!value) {
    return headers
  }

  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    const colonIndex = trimmed.indexOf(':')
    if (colonIndex === -1) {
      continue
    }
    const key = trimmed.slice(0, colonIndex).trim()
    const headerValue = trimmed.slice(colonIndex + 1).trim()
    if (key) {
      headers[key] = headerValue
    }
  }

  return headers
}

function getOpenAIBaseURL(): string {
  return (process.env.OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL).replace(
    /\/$/,
    '',
  )
}

function getOpenAIKey(): string {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is required when CLAUDE_CODE_USE_OPENAI=1')
  }
  return apiKey
}

function getOpenAIHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${getOpenAIKey()}`,
    'Content-Type': 'application/json',
    'User-Agent': getUserAgent(),
    ...parseHeaderEnv(process.env.ANTHROPIC_CUSTOM_HEADERS),
    ...parseHeaderEnv(process.env.OPENAI_CUSTOM_HEADERS),
  }
}

function stringFromUnknown(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (value === undefined || value === null) {
    return ''
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function formatToolResultContent(content: ToolResultBlockParam['content']): string {
  if (typeof content === 'string') {
    return content
  }

  if (!Array.isArray(content)) {
    return stringFromUnknown(content)
  }

  return content
    .map(block => {
      if (typeof block === 'string') {
        return block
      }
      if (isObject(block) && block.type === 'text' && 'text' in block) {
        return typeof block.text === 'string' ? block.text : ''
      }
      return stringFromUnknown(block)
    })
    .filter(Boolean)
    .join('\n\n')
}

function blockToText(block: ContentBlockParam | BetaContentBlock): string {
  if (block.type === 'text') {
    return block.text
  }
  if (block.type === 'document') {
    return '[Document block omitted in OpenAI mode]'
  }
  if (block.type === 'thinking' || block.type === 'redacted_thinking') {
    return ''
  }
  return `[Unsupported content block: ${block.type}]`
}

function blockToImagePart(
  block: ContentBlockParam,
): Record<string, unknown> | null {
  if (block.type !== 'image') {
    return null
  }
  if (!isObject(block.source)) {
    return null
  }
  if (
    block.source.type === 'base64' &&
    typeof block.source.media_type === 'string' &&
    typeof block.source.data === 'string'
  ) {
    return {
      type: 'image_url',
      image_url: {
        url: `data:${block.source.media_type};base64,${block.source.data}`,
      },
    }
  }
  return null
}

function contentToOpenAIUserMessages(
  content: string | ContentBlockParam[],
): OpenAIRequestMessage[] {
  if (typeof content === 'string') {
    return [{ role: 'user', content }]
  }

  const messages: OpenAIRequestMessage[] = []
  let parts: Array<Record<string, unknown>> = []

  const flushParts = () => {
    if (parts.length === 0) {
      return
    }
    const contentValue =
      parts.length === 1 && parts[0]?.type === 'text'
        ? stringFromUnknown(parts[0].text)
        : parts
    messages.push({ role: 'user', content: contentValue })
    parts = []
  }

  for (const block of content) {
    if (block.type === 'tool_result') {
      flushParts()
      messages.push({
        role: 'tool',
        tool_call_id: block.tool_use_id,
        content: `${block.is_error ? '[Tool error]\n' : ''}${formatToolResultContent(block.content)}`,
      })
      continue
    }

    const imagePart = blockToImagePart(block)
    if (imagePart) {
      parts.push(imagePart)
      continue
    }

    const text = blockToText(block)
    if (text) {
      parts.push({ type: 'text', text })
    }
  }

  flushParts()
  return messages
}

function contentToOpenAIAssistantMessage(
  content: string | BetaContentBlock[],
): OpenAIRequestMessage | null {
  if (typeof content === 'string') {
    return { role: 'assistant', content }
  }

  const textParts: string[] = []
  const toolCalls: NonNullable<OpenAIRequestMessage['tool_calls']> = []

  for (const block of content) {
    if (block.type === 'text') {
      textParts.push(block.text)
      continue
    }
    if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id,
        type: 'function',
        function: {
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        },
      })
      continue
    }

    const text = blockToText(block)
    if (text) {
      textParts.push(text)
    }
  }

  if (textParts.length === 0 && toolCalls.length === 0) {
    return null
  }

  return {
    role: 'assistant',
    content: textParts.length > 0 ? textParts.join('\n\n') : null,
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  }
}

function convertMessagesForQuery(
  messages: Message[],
  tools: Tools,
): OpenAIRequestMessage[] {
  const normalizedMessages = normalizeMessagesForAPI(messages, tools)
  const requestMessages: OpenAIRequestMessage[] = []

  for (const message of normalizedMessages) {
    if (message.type === 'user') {
      requestMessages.push(...contentToOpenAIUserMessages(message.message.content))
      continue
    }

    const assistantMessage = contentToOpenAIAssistantMessage(
      message.message.content,
    )
    if (assistantMessage) {
      requestMessages.push(assistantMessage)
    }
  }

  return requestMessages
}

function convertMessagesForSideQuery(
  messages: OpenAISideQueryParams['messages'],
): OpenAIRequestMessage[] {
  const requestMessages: OpenAIRequestMessage[] = []

  for (const message of messages) {
    if (message.role === 'user') {
      requestMessages.push(...contentToOpenAIUserMessages(message.content))
      continue
    }

    const assistantMessage = contentToOpenAIAssistantMessage(
      typeof message.content === 'string'
        ? message.content
        : (message.content as BetaContentBlock[]),
    )
    if (assistantMessage) {
      requestMessages.push(assistantMessage)
    }
  }

  return requestMessages
}

function convertToolSchemas(
  toolSchemas:
    | OpenAISideQueryParams['tools']
    | unknown[],
): OpenAITool[] {
  if (!toolSchemas?.length) {
    return []
  }

  return toolSchemas.flatMap(rawTool => {
    const tool = isObject(rawTool) ? rawTool : {}
    const name = typeof tool.name === 'string' ? tool.name : undefined
    if (!name) {
      return []
    }
    const description =
      typeof tool.description === 'string' ? tool.description : undefined
    const inputSchema = isObject(tool.input_schema)
      ? tool.input_schema
      : { type: 'object', properties: {} }
    return [
      {
        type: 'function' as const,
        function: {
          name,
          ...(description ? { description } : {}),
          parameters: inputSchema,
          ...(tool.strict === true ? { strict: true } : {}),
        },
      },
    ]
  })
}

function mapToolChoice(
  toolChoice: { type?: string; name?: string } | undefined,
): 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } } | undefined {
  if (!toolChoice || !toolChoice.type || toolChoice.type === 'auto') {
    return undefined
  }

  if (toolChoice.type === 'tool' && toolChoice.name) {
    return {
      type: 'function',
      function: { name: toolChoice.name },
    }
  }

  if (toolChoice.type === 'none') {
    return 'none'
  }

  if (toolChoice.type === 'any') {
    return 'required'
  }

  return undefined
}

function mapResponseFormat(
  outputFormat: OpenAISideQueryParams['output_format'] | undefined,
): Record<string, unknown> | undefined {
  if (outputFormat?.type !== 'json_schema' || !outputFormat.schema) {
    return undefined
  }

  return {
    type: 'json_schema',
    json_schema: {
      name: 'structured_output',
      strict: true,
      schema: outputFormat.schema,
    },
  }
}

function mapFinishReason(finishReason: string | null | undefined): string | null {
  switch (finishReason) {
    case 'tool_calls':
      return 'tool_use'
    case 'stop':
      return 'end_turn'
    case 'length':
      return 'max_tokens'
    default:
      return finishReason ?? null
  }
}

function parseToolArguments(argumentsText: string | undefined): Record<string, unknown> {
  if (!argumentsText) {
    return {}
  }
  try {
    const parsed = JSON.parse(argumentsText)
    return isObject(parsed) ? parsed : { value: parsed }
  } catch {
    return { raw_arguments: argumentsText }
  }
}

function responseToAssistantMessage(params: {
  response: OpenAIResponse
  model: string
  requestId?: string
}): AssistantMessage {
  const choice = params.response.choices?.[0]
  const message = choice?.message
  if (!message) {
    throw new Error('OpenAI API returned no assistant message')
  }

  const content: BetaContentBlock[] = []
  if (message.content) {
    content.push({
      type: 'text',
      text: message.content,
    } as BetaContentBlock)
  }

  for (const toolCall of message.tool_calls || []) {
    if (toolCall.type !== 'function' || !toolCall.function?.name) {
      continue
    }
    content.push({
      type: 'tool_use',
      id: toolCall.id || `toolu_${randomUUID()}`,
      name: toolCall.function.name,
      input: parseToolArguments(toolCall.function.arguments),
    } as BetaContentBlock)
  }

  const usage = params.response.usage

  return {
    type: 'assistant',
    uuid: randomUUID(),
    timestamp: Date.now(),
    message: {
      id: params.response.id || randomUUID(),
      model: params.response.model || params.model,
      role: 'assistant',
      content,
      usage: usage
        ? {
            input_tokens: usage.prompt_tokens ?? 0,
            output_tokens: usage.completion_tokens ?? 0,
            cache_read_input_tokens:
              usage.prompt_tokens_details?.cached_tokens ?? 0,
          }
        : undefined,
      stop_reason: mapFinishReason(choice?.finish_reason),
      type: 'message',
    },
    ...(params.requestId ? { requestId: params.requestId } : {}),
  }
}

async function createOpenAICompletion(params: {
  model: string
  systemText?: string
  messages: OpenAIRequestMessage[]
  tools?: OpenAITool[]
  toolChoice?: { type?: string; name?: string }
  outputFormat?: OpenAISideQueryParams['output_format']
  maxTokens?: number
  temperature?: number
  stopSequences?: string[]
  signal?: AbortSignal
  querySource: QuerySource
}): Promise<{ response: OpenAIResponse; requestId?: string }> {
  if (params.signal?.aborted) {
    throw new APIUserAbortError()
  }

  const body: Record<string, unknown> = {
    model: normalizeModelStringForAPI(params.model || DEFAULT_OPENAI_MODEL),
    messages: [
      ...(params.systemText
        ? [{ role: 'system' as const, content: params.systemText }]
        : []),
      ...params.messages,
    ],
  }

  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools
  }
  const toolChoice = mapToolChoice(params.toolChoice)
  if (toolChoice) {
    body.tool_choice = toolChoice
  }
  const responseFormat = mapResponseFormat(params.outputFormat)
  if (responseFormat) {
    body.response_format = responseFormat
  }
  if (typeof params.maxTokens === 'number') {
    body.max_completion_tokens = params.maxTokens
  }
  if (typeof params.temperature === 'number') {
    body.temperature = params.temperature
  }
  if (params.stopSequences?.length) {
    body.stop = params.stopSequences
  }

  const start = Date.now()
  let response: Response
  try {
    response = await fetch(
      `${getOpenAIBaseURL()}/chat/completions`,
      {
        method: 'POST',
        headers: getOpenAIHeaders(),
        body: JSON.stringify(body),
        signal: params.signal,
        ...getProxyFetchOptions(),
      } as RequestInit,
    )
  } catch (error) {
    if (params.signal?.aborted) {
      throw new APIUserAbortError()
    }
    throw error
  }

  const requestId = response.headers.get('x-request-id') ?? undefined

  if (!response.ok) {
    const errorPayload = await response.text()
    throw new Error(
      `OpenAI API error (${response.status}): ${errorPayload || response.statusText}`,
    )
  }

  const payload = (await response.json()) as OpenAIResponse
  const now = Date.now()
  const lastCompletion = getLastApiCompletionTimestamp()
  logEvent('tengu_api_success', {
    requestId:
      requestId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    querySource:
      params.querySource as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    model:
      body.model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    inputTokens: payload.usage?.prompt_tokens ?? 0,
    outputTokens: payload.usage?.completion_tokens ?? 0,
    cachedInputTokens: payload.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    uncachedInputTokens: 0,
    durationMsIncludingRetries: now - start,
    timeSinceLastApiCallMs:
      lastCompletion !== null ? now - lastCompletion : undefined,
  })
  setLastApiCompletionTimestamp(now)

  return { response: payload, requestId }
}

export async function queryModelWithoutStreaming({
  messages,
  systemPrompt,
  tools,
  signal,
  options,
}: {
  messages: Message[]
  systemPrompt: SystemPrompt
  thinkingConfig: ThinkingConfig
  tools: Tools
  signal: AbortSignal
  options: OpenAIQueryOptions
}): Promise<AssistantMessage> {
  const toolSchemas = await Promise.all(
    tools.map(tool =>
      toolToAPISchema(tool, {
        getToolPermissionContext: options.getToolPermissionContext,
        tools,
        agents: options.agents,
        allowedAgentTypes: options.allowedAgentTypes,
        model: options.model,
      }),
    ),
  )

  const { response, requestId } = await createOpenAICompletion({
    model: options.model,
    systemText: [...systemPrompt].join('\n\n'),
    messages: convertMessagesForQuery(messages, tools),
    tools: convertToolSchemas(toolSchemas),
    toolChoice: options.toolChoice,
    signal,
    querySource: options.querySource,
  })

  return responseToAssistantMessage({
    response,
    model: options.model,
    requestId,
  })
}

export async function* queryModelWithStreaming({
  messages,
  systemPrompt,
  thinkingConfig,
  tools,
  signal,
  options,
}: {
  messages: Message[]
  systemPrompt: SystemPrompt
  thinkingConfig: ThinkingConfig
  tools: Tools
  signal: AbortSignal
  options: OpenAIQueryOptions
}): AsyncGenerator<
  StreamEvent | AssistantMessage | SystemAPIErrorMessage,
  void
> {
  void thinkingConfig
  yield await queryModelWithoutStreaming({
    messages,
    systemPrompt,
    thinkingConfig,
    tools,
    signal,
    options,
  })
}

export async function querySideWithOpenAI(
  params: OpenAISideQueryParams,
): Promise<{
  id: string
  type: 'message'
  role: 'assistant'
  content: BetaContentBlock[]
  model: string
  usage: {
    input_tokens: number
    output_tokens: number
    cache_creation_input_tokens?: number
    cache_read_input_tokens?: number
  }
  stop_reason: string | null
}> {
  const systemText = params.systemBlocks.map(block => block.text).join('\n\n')
  const request = async () =>
    createOpenAICompletion({
      model: params.model,
      systemText,
      messages: convertMessagesForSideQuery(params.messages),
      tools: convertToolSchemas(params.tools),
      toolChoice: params.tool_choice,
      outputFormat: params.output_format,
      maxTokens: params.max_tokens,
      temperature: params.temperature,
      stopSequences: params.stop_sequences,
      signal: params.signal,
      querySource: params.querySource,
    })

  let attempt = 0
  let completion: Awaited<ReturnType<typeof createOpenAICompletion>> | undefined
  while (attempt <= (params.maxRetries ?? 2)) {
    try {
      completion = await request()
      break
    } catch (error) {
      if (params.signal?.aborted) {
        throw new APIUserAbortError()
      }
      if (attempt >= (params.maxRetries ?? 2)) {
        throw error
      }
      attempt++
    }
  }

  if (!completion) {
    throw new Error('OpenAI side query failed before completion')
  }

  const assistantMessage = responseToAssistantMessage({
    response: completion.response,
    model: params.model,
    requestId: completion.requestId,
  })

  return {
    id: assistantMessage.message.id,
    type: 'message',
    role: 'assistant',
    content: assistantMessage.message.content,
    model: assistantMessage.message.model,
    usage: assistantMessage.message.usage || {
      input_tokens: 0,
      output_tokens: 0,
    },
    stop_reason: assistantMessage.message.stop_reason || null,
  }
}
