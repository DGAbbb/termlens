#!/usr/bin/env node
/* 真实 DeepSeek API 冒烟（手动执行，默认不联网）。
 * API Key 只从环境变量 DEEPSEEK_API_KEY 读取；本脚本不会打印或保存 Key。
 * 运行本脚本即表示你主动发起一次会消耗额度的 DeepSeek 请求。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const llm = require('../core/llm.js');

const USAGE = `用法: set DEEPSEEK_API_KEY 后运行
  npm run live:deepseek
  npm run live:deepseek -- --text "模型微调" --context "所在段落上下文" --model deepseek-chat

参数:
  --text <选中文本>      默认 "模型微调"
  --context <上下文>     默认包含示例句
  --model <模型>         deepseek-chat 或 deepseek-reasoner，默认 deepseek-chat
  --timeout <毫秒>       请求超时，默认 25000
  --help                 显示本帮助

说明:
  - Key 只从环境变量 DEEPSEEK_API_KEY 读取，不写入项目文件。
  - 请使用 DeepSeek 开放平台的 API Key（通常以 sk- 开头），不要用网页登录 token。
  - 该脚本会真实调用 https://api.deepseek.com/chat/completions，可能产生费用；请勿在自动化测试中默认运行。`;

function parseArgs(argv) {
  const opts = {
    text: '模型微调',
    context: 'Python、PyTorch、数据处理、模型微调与部署、Git/Linux/Docker，这些是大厂 AI 岗位的通用底座。',
    model: llm.DEFAULT_MODEL,
    timeoutMs: 25000,
    help: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      i += 1;
      return argv[i];
    };
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--text') opts.text = next();
    else if (arg === '--context') opts.context = next();
    else if (arg === '--model') opts.model = next();
    else if (arg === '--timeout') opts.timeoutMs = Number(next());
    else throw new Error(`未知参数: ${arg}`);
  }
  return opts;
}

function fail(message) {
  console.error(message);
  process.exitCode = 2;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail(String(error && error.message ? error.message : error));
    console.error('');
    console.error(USAGE);
    return;
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }

  const apiKey = typeof process.env.DEEPSEEK_API_KEY === 'string' ? process.env.DEEPSEEK_API_KEY.trim() : '';
  if (!apiKey) {
    fail('未提供 DEEPSEEK_API_KEY，因此不会发起任何网络请求。');
    console.error('请在当前终端临时设置环境变量后再运行（Key 不要发到聊天或写进项目）：');
    console.error('  PowerShell: $env:DEEPSEEK_API_KEY = \'sk-...\'; npm run live:deepseek');
    console.error('  Bash:       export DEEPSEEK_API_KEY=\'sk-...\'; npm run live:deepseek');
    return;
  }
  if (/^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(apiKey)) {
    fail('看起来这是 JWT 登录 token，不是 DeepSeek API Key；已拒绝发起请求。请使用开放平台的 API Key（通常以 sk- 开头）。');
    return;
  }
  if (!apiKey.startsWith('sk-')) {
    console.warn('提示：DeepSeek 开放平台的 API Key 通常以 sk- 开头；请确认它来自 API Keys 页面而不是登录 token。');
  }
  if (!llm.MODELS.includes(opts.model)) {
    fail(`模型只能是 ${llm.MODELS.join(' / ')}，收到: ${opts.model}`);
    return;
  }
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) {
    fail('--timeout 必须是大于 0 的毫秒数');
    return;
  }

  const input = llm.validateInput({ text: opts.text, context: opts.context });
  if (!input.ok) {
    const reasons = {
      NO_TEXT: '选中文本为空',
      TEXT_TOO_LONG: `选中文本超过 ${llm.MAX_TEXT} 字符`
    };
    fail(`输入校验失败: ${reasons[input.code] || input.code}`);
    return;
  }

  console.log(`即将真实请求 ${llm.ENDPOINT}`);
  console.log(`模型: ${opts.model} | 选中文本: ${input.text.length} 字 | 上下文: ${input.context.length} 字`);
  console.log('注意：这会消耗你的 DeepSeek 额度，并会把所选文本与上下文发送给 DeepSeek。');
  console.log('');

  const result = await llm.requestExplanation({
    apiKey,
    model: opts.model,
    text: input.text,
    context: input.context,
    timeoutMs: opts.timeoutMs
  });

  if (result.ok) {
    console.log(`OK 真实 API 调用成功，得到 ${result.explanation.length} 字解释：`);
    console.log('');
    console.log(result.explanation);
    process.exitCode = 0;
    return;
  }

  const hints = {
    UNAUTHORIZED: '请检查 Key 是否正确、是否属于开放平台而非网页登录 token。',
    INSUFFICIENT_BALANCE: '账号余额不足。',
    RATE_LIMITED: '请求过于频繁，请稍后重试。',
    NETWORK: '网络不可达、DNS/TLS 失败或被代理拦截。',
    TIMEOUT: '请求超时。',
    BAD_REQUEST: '请求被拒绝（文本/Key 过长或参数不合法）。',
    BAD_RESPONSE: '服务端返回了无法解析的内容。',
    SERVER_ERROR: '服务端 5xx。'
  };
  console.error(`FAILED 真实 API 调用失败: ${result.code}${result.status ? ` (HTTP ${result.status})` : ''}`);
  if (hints[result.code]) console.error(`提示: ${hints[result.code]}`);
  process.exitCode = 1;
}

await main();
