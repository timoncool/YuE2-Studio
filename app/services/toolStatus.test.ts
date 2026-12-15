import { describe, expect, it } from 'vitest';
import { readOk, statusFailure } from './toolStatus';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import { songErrorText } from '../i18n/songErrors';

describe('training card refusals', () => {
  it('keeps the training reason on a refused stem split and the raw error in details', async () => {
    const refused = Response.json({ code: 'card_busy_training', error: 'trainer active' }, { status: 409 });
    const failure = await readOk(refused).catch(error => statusFailure('separate', error));
    expect(failure).toMatchObject({ key: 'separate', detail: '409 trainer active', reason: { code: 'card_busy_training' } });
    expect(songErrorText({ code: 'card_busy_training' }, 'ru')).toBe(serviceErrorStrings.ru.card_busy_training);
  });

  it('does not describe other conflicts as training', async () => {
    const refused = Response.json({ error: 'a track is already being separated' }, { status: 409 });
    const failure = await readOk(refused).catch(error => statusFailure('separate', error));
    expect(failure).toMatchObject({ reason: { code: 'httpStatus', status: 409 } });
  });
});
