import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameState } from '../src/types.js';
import { createHarness, GUILD_ID, participant } from './helpers/harness.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Выдача ролей в приватный канал (вместо ЛС)', () => {
  it('по умолчанию роль выдаётся в приватный канал, а не в ЛС', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();

    expect(h.messaging.roleDeliveries).toHaveLength(1);
    const delivery = h.messaging.roleDeliveries[0]!;
    expect(delivery.userId).toBe('1');
    expect(delivery.via).toBe('private_channel');
    expect(delivery.info.role).toBe('maniac');
    expect(delivery.playerName).toBe('Player1');

    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
  });

  it('шериф тоже получает роль в свой приватный канал', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);
    await h.startAndPrepare();

    expect(h.messaging.roleDeliveries).toHaveLength(2);
    expect(h.messaging.roleDeliveries.every((d) => d.via === 'private_channel')).toBe(true);
    const [maniac, sheriff] = h.messaging.roleDeliveries;
    expect(maniac!.info.role).toBe('maniac');
    expect(sheriff!.info.role).toBe('sheriff');
    expect(maniac!.userId).not.toBe(sheriff!.userId);
  });

  it('канал создать не удалось — роль уходит резервным ЛС, раунд начинается', async () => {
    const h = createHarness({ deterministic: true });
    h.messaging.failChannelFor.add('1'); // маньяк = первый участник
    await h.join();
    await h.startAndPrepare();

    expect(h.messaging.roleDeliveries).toHaveLength(1);
    expect(h.messaging.roleDeliveries[0]!.via).toBe('dm');
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(status?.roundNumber).toBe(1);
    // Отмены раунда не было — доставка состоялась.
    expect(h.messaging.cancellations).toHaveLength(0);
  });

  it('канал недоступен у шерифа — резервное ЛС, обе роли доставлены', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);
    h.messaging.failChannelFor.add('2'); // шериф = второй участник
    await h.startAndPrepare();

    const maniac = h.messaging.roleDeliveries.find((d) => d.info.role === 'maniac')!;
    const sheriff = h.messaging.roleDeliveries.find((d) => d.info.role === 'sheriff')!;
    expect(maniac.via).toBe('private_channel');
    expect(sheriff.via).toBe('dm');
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
  });

  it('ни канал, ни ЛС — раунд отменён, история маньяков не пополняется', async () => {
    const h = createHarness({ deterministic: true });
    h.messaging.failDeliveryFor.add('1');
    await h.join();
    await h.startAndPrepare();

    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(status?.maniacHistoryCount).toBe(0);
    expect(h.messaging.roundActives).toHaveLength(0);
    expect(h.db.listRounds(GUILD_ID)).toHaveLength(0);
  });

  it('канал недоступен у шерифа и ЛС закрыты — маньяку уходит отмена роли', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);
    h.messaging.failDeliveryFor.add('2');
    await h.startAndPrepare();

    expect(h.messaging.cancellations).toHaveLength(1);
    expect(h.messaging.cancellations[0]!.userId).toBe('1');
    expect(h.messaging.cancellations[0]!.info.role).toBe('maniac');
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(h.messaging.roundActives).toHaveLength(0);
  });

  it('каналы ролей удаляются в конце раунда и ещё раз при /restart_game', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    expect(h.messaging.cleanupCalls).toBe(0); // во время раунда канал живёт

    await h.manager.declareWin('maniac');
    expect(h.messaging.cleanupCalls).toBe(1); // раунд закончился — канал удалён

    await h.manager.restartSession();
    expect(h.messaging.cleanupCalls).toBe(2); // сброс дочистает следы

    // После сброса канал создаётся заново для новой сессии.
    await h.startAndPrepare();
    expect(h.messaging.roleDeliveries.length).toBeGreaterThan(1);
    expect(h.messaging.roleDeliveries[h.messaging.roleDeliveries.length - 1]!.via).toBe('private_channel');
  });

  it('каждый раунд выдаёт роли заново: прошлые каналы уже удалены', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);
    // Раунд 1: маньяк 1, шериф 2. Раунд 2: маньяк 2, шериф 1.
    await h.startAndPrepare();
    expect(h.messaging.roleDeliveries).toHaveLength(2);
    await h.manager.declareWin('maniac');
    expect(h.messaging.cleanupCalls).toBe(1);

    await h.startAndPrepare();
    expect(h.messaging.roleDeliveries).toHaveLength(4); // роли выданы снова
    expect(h.messaging.roleDeliveries.every((d) => d.via === 'private_channel')).toBe(true);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
  });

  it('публичные объявления не раскрывают, кому выдана роль', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);
    await h.startAndPrepare();

    const publicTexts = [
      ...h.messaging.preparings.map((p) => JSON.stringify(p)),
      ...h.messaging.roundActives.map((p) => JSON.stringify(p)),
      ...h.messaging.notices.map((n) => n.description),
    ];
    for (const text of publicTexts) {
      expect(text).not.toContain('Player1');
      expect(text).not.toContain('<@1>');
      expect(text).not.toContain('role-channel-');
    }
  });
});
