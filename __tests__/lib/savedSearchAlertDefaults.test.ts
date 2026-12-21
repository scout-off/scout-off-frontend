import { savedSearchAlertDefaults } from '../../lib/savedSearchAlertDefaults';
import { validateSavedSearchAlert } from '../../lib/savedSearchAlertValidation';

describe('savedSearchAlertDefaults', () => {
  it('pins the exact default values', () => {
    expect(savedSearchAlertDefaults).toEqual({
      enabled: false,
      frequency: 'daily',
      channels: ['email'],
      includeNewMatchesOnly: true,
    });
  });

  it('passes the API/store validation', () => {
    expect(validateSavedSearchAlert(savedSearchAlertDefaults)).toBe(true);
  });

  it('is frozen so consumers cannot mutate the shared defaults', () => {
    expect(Object.isFrozen(savedSearchAlertDefaults)).toBe(true);
    expect(Object.isFrozen(savedSearchAlertDefaults.channels)).toBe(true);
  });
});
