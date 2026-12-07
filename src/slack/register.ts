import type { App, BlockAction, ButtonAction, StaticSelectAction } from '@slack/bolt';
import type { SlackController } from './controller.js';
import { ANSWER_BLOCK, ANSWER_INPUT, ANSWER_VIEW } from './ids.js';

/** Connects Bolt's listeners to the controller. Kept thin: all the decisions are in SlackController. */
export function registerHandlers(app: App, controller: SlackController): void {
  app.command('/acro', async ({ command, ack, respond }) => {
    await ack();
    const reply = await controller.command({
      userId: command.user_id,
      userName: command.user_name,
      channelId: command.channel_id,
      text: command.text,
    });
    if (reply) await respond({ response_type: 'ephemeral', text: reply });
  });

  app.action<BlockAction<ButtonAction | StaticSelectAction>>({ type: 'block_actions', action_id: /^acro_/ }, async ({ action, body, ack, respond }) => {
    await ack();
    // A cleared select sends no option: nothing to do.
    const value = action.type === 'static_select' ? (action.selected_option as typeof action.selected_option | null)?.value : action.value;
    if (action.type === 'static_select' && value === undefined) return;
    const reply = await controller.action({
      actionId: action.action_id,
      value: value ?? '',
      userId: body.user.id,
      userName: body.user.name ?? body.user.username ?? body.user.id,
      triggerId: body.trigger_id,
    });
    if (reply) await respond({ response_type: 'ephemeral', replace_original: false, text: reply });
  });

  app.view(ANSWER_VIEW, async ({ ack, body, view }) => {
    const error = controller.submitAnswer({
      userId: body.user.id,
      viewId: view.id,
      privateMetadata: view.private_metadata,
      text: view.state.values[ANSWER_BLOCK]?.[ANSWER_INPUT]?.value ?? '',
    });
    if (error) await ack({ response_action: 'errors', errors: { [ANSWER_BLOCK]: error } });
    else await ack();
  });

  app.view({ callback_id: ANSWER_VIEW, type: 'view_closed' }, async ({ ack, view }) => {
    await ack();
    controller.answerFormClosed(view.id);
  });

  // Channel chat (message.channels / message.groups events) keeps the board at the bottom.
  // Slack only sends these for channels the app is a member of.
  app.event('message', async ({ event }) => {
    const message = event as unknown as {
      channel: string;
      user?: string;
      ts: string;
      thread_ts?: string;
      subtype?: string;
      bot_id?: string;
    };
    controller.channelMessage({
      channelId: message.channel,
      userId: message.user,
      ts: message.ts,
      threadTs: message.thread_ts,
      subtype: message.subtype,
      botId: message.bot_id,
    });
  });
}
