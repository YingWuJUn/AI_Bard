// 给类型检查（npm test 里的 scripts/test-types.js）和编辑器看的接口说明，运行时不加载。
// 写的是模块之间约定好的形状：调模型时传什么、连接（适配器）要提供什么、用量怎么报。

/** 一次调用的用量。input 含缓存读写；cacheWrite1h 是写缓存里留 1 小时的那部分（没有就当全是 1 小时的） */
export interface Usage {
  input?: number; output?: number; total?: number;
  cacheRead?: number; cacheWrite?: number; cacheWrite1h?: number;
  searches?: number; estimated?: boolean;
}

export interface Message { role: 'user' | 'assistant' | string; content: any; [extra: string]: any }
export interface Image { mime: string; data: string }

/** 提示缓存：'5m' 只留 5 分钟（写入 1.25 倍价），'off' 不用；不传按连接自己的默认 */
export type CacheHint = '5m' | 'off';

/** 适配器的 chat() 收到的参数（ModelHub.llm 填好连接设置后传进来） */
export interface ChatOptions {
  system?: string;
  messages?: Message[];
  schema?: Record<string, any>;
  images?: Image[];
  maxTokens?: number;
  model?: string;
  effort?: string;
  options?: Record<string, any>;
  webSearch?: { maxUses?: number } | false;
  onSources?: (sources: Array<{ title?: string; url: string }>, searches?: number) => void;
  onUsage?: (u: Usage) => void;
  /** Claude Code 接着同一段对话：id 为空就开新的，回来后把新对话的 id 写回 id、再告诉 onId */
  session?: { id: string; onId?: (id: string) => void };
  cache?: CacheHint;
  workDir?: string;
}

/** ModelHub.llm(role, 这些) */
export interface LlmOptions extends Omit<ChatOptions, 'model' | 'effort' | 'options' | 'workDir'> {
  use?: { adapter: string; model?: string; effort?: string };
  label?: string;
  allowDisk?: boolean;
}

export interface ImageOptions {
  prompt: string;
  refImages?: string[];
  outPath?: string;
  model?: string;
  options?: Record<string, any>;
  workDir?: string;
  onUsage?: (u: Usage) => void;
}

/** 命令行工具画图（Gemini CLI、反重力）：要在 workDir 里跑、把图存到 outPath，这两个路径必须给 */
export interface CliImageOptions extends ImageOptions { outPath: string; workDir: string }

export interface JudgeOptions {
  state: string;
  questions: Record<string, any>;
  model?: string;
  options?: Record<string, any>;
  onUsage?: (u: Usage) => void;
}

/** 命令行工具连接（adapters/command.js 的 makeCli） */
export interface CliSpec {
  id: string; name: string; description: string; setup?: string[];
  command: string; args: string;
  promptVia?: 'arg' | 'stdin';
  stdinPrompt?: (argsTemplate: string) => boolean;
  cacheEnv?: Partial<Record<CacheHint, Record<string, string>>>;
  models?: string[]; env?: Record<string, string>;
  imageModels?: string[]; generateImage?: (o: CliImageOptions) => Promise<any>;
  efforts?: string[]; effortArgs?: (effort: string) => string[];
  webSearchArgs?: string[];
  lean?: (o: { system: string; web: boolean; file: string }) => string[];
  acpCmd?: boolean; effortInName?: boolean; listArgs?: string[];
}

/** OpenAI 兼容接口的几种预设（adapters/openai-api.js 的 make） */
export interface OpenAiSpec {
  id: string; name: string; description: string; setup?: string[];
  preset?: string;
  fixed?: { label: string; baseUrl: string; apiKeyEnv: string; models: string[] };
}
