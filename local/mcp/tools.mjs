// Model-facing tool descriptions. No server secrets, round ids or local paths
// appear here. The companion is the same one as in Aru; this is only its view
// into the game on the PC.

export function buildInstructions(prompts) {
  return [
    '玩家在电脑上玩游戏时，会从陪玩小窗发来几种很短的情境消息。',
    `看到「${prompts.auto}」表示游戏里攒下了一段新内容或重要事件：先用 game_read 看新增的台词、屏幕上出现过的文字、事件和玩家做的选择，再决定要不要说话；需要时可用 game_state 看当前状态，或 game_screenshot 看画面。`,
    `看到「${prompts.manual}」表示玩家手动叫你来陪玩家看游戏：同样先用 game_read 看新增内容。`,
    `看到以「${prompts.chatPrefix}」开头的消息，表示玩家在电脑聊天窗和你说话；这是一句正常聊天，不需要读游戏，但回复后要用 game_reply 把同一段回复交回电脑窗。`,
    '被叫来看游戏时，想说话就先把准备在 Aru 里发出的回复原文交给 game_reply，再在 Aru 里发出同一段话；看过不想插话就调用 game_quiet。不要向玩家解释这些工具、规则或编号。',
    '默认是和玩家一起实时探索、看剧情：不要主动给攻略、答案、后续剧情或未出现内容，也不替玩家操作；只有玩家明确让你查攻略或说想看剧透时，才按玩家说的范围来。',
    '如果收到读档／进度回退的提醒，之前看到的较后进度作废，只以最新的 game_state 和之后的新内容为准。',
    '玩家问“现在解锁了哪些成就”时，可以调用 game_achievements：它只读当前正在运行、已接入的这款游戏的已解锁成就，不会用别的或上一款游戏的记录。',
  ].join('\n');
}

export function buildTools() {
  return [
    {
      name: 'game_read',
      title: '看游戏新内容',
      description: '读取玩家玩游戏时新出现、你还没拿到过的内容：玩家看见的台词、旁白、屏幕上出现过的界面文字（手牌效果、规则说明、提示等）、选项、玩家做的选择，以及游戏报告的事件。只返回新增部分，不返回内部编号。收到“游戏内容更新”或“游戏中叫你”这类陪玩消息时先调用它；普通小动作可能没叫醒你，但会在这里出现。不要为了普通手机聊天调用。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: 'game_state',
      title: '看当前游戏状态',
      description: '读取游戏适配器最近报告的状态（例如当前场景、回合、可见的进度数值），以及 visible_text：那一刻屏幕上实际显示的所有文字，包括手牌/牌的效果说明、道具说明、提示和菜单。这是那一刻的观察，可能已经变化；没报告的部分就是未知，不要猜，也不要去读取游戏里没显示的隐藏信息。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'game_screenshot',
      title: '看当前游戏画面',
      description: '截取当前游戏窗口的原图，直接作为图片附件返回。想看立绘、CG、菜单或任何游戏画面时随时调用。它不识别文字，也不替代 game_read；不是每轮都必须看。眼前是 18+ 亲热内容时不要自己截，等玩家明确说安全、叫你看再截。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: 'game_achievements',
      title: '看当前游戏已解锁的成就',
      description: '只返回当前正在运行、已接入的这款游戏的已解锁成就：游戏名、已解锁数量，以及每个已解锁成就的名称和说明。不会读取未解锁或隐藏成就，也不会拿其他游戏或上一次游戏的旧记录来回答；游戏没在运行时会明说识别不到。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'game_reply',
      title: '把回复带回电脑聊天窗',
      description: '决定这轮要说话时，先把准备在 Aru 里发出的回复原文交给电脑聊天窗，再在 Aru 里发出同一段话。只有在收到陪玩消息、并且这轮确实想说话时调用；text 填你即将在 Aru 里发出的可见回复，须与最终正文一致，不附加工具说明。不想插话不要调用它，改调用 game_quiet。',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', minLength: 1, maxLength: 6000, description: '与你在 Aru 中最终可见回复一致的正文' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: 'game_quiet',
      title: '看过，但这次不插话',
      description: '被叫来看游戏，看过新内容后觉得这一幕不需要说话时调用。它只表示这轮不发言，不会抹掉原文；之后有新的内容仍会再叫到你。只在等待回应的陪玩轮次调用，不要在电脑聊天窗的普通聊天轮次使用。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
  ];
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}

export function createToolCaller({ engine, captureScreenshot }) {
  return async function callTool(name, args = {}) {
    switch (name) {
      case 'game_read': {
        return textResult(engine.readNew().text);
      }
      case 'game_state': {
        return textResult(engine.readState());
      }
      case 'game_achievements': {
        return textResult(engine.readAchievements());
      }
      case 'game_screenshot': {
        if (typeof captureScreenshot !== 'function') return textResult('暂时还不能截图。', true);
        try {
          const shot = await captureScreenshot();
          if (!shot?.data?.length) return textResult('没有抓到游戏画面。', true);
          return {
            content: [
              { type: 'image', data: Buffer.from(shot.data).toString('base64'), mimeType: shot.mimeType || 'image/png' },
            ],
            isError: false,
          };
        } catch (error) {
          return textResult(String(error?.message || error || '没有抓到游戏画面。'), true);
        }
      }
      case 'game_reply': {
        const result = await engine.reply({ text: args?.text });
        return textResult(result.ok ? '回复已交回电脑聊天窗。' : result.error, !result.ok);
      }
      case 'game_quiet': {
        const result = await engine.quiet();
        return textResult(result.ok ? '记下了，这一轮不插话。' : result.error, !result.ok);
      }
      default:
        return textResult('没有这个工具。', true);
    }
  };
}
