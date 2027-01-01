import { jungleScoring, jungleSettings, type JungleSettings } from '@/lib/jungle';

const schedule = [
  ['totalRounds', '圈數', 1, 32],
  ['boardsPerRound', '每圈副數', 1, 16],
] as const;
const scoring = [
  ['winPoints', '勝分', 0, 10000],
  ['tiePoints', '和分', 0, 10000],
  ['lossPoints', '負分', 0, 10000],
  ['correctAccusationBonus', '探員指認獎金', 0, 10000],
  ['spyMultiplier0', '間諜 0 票（%）', 0, 100],
  ['spyMultiplier1', '間諜 1 票（%）', 0, 100],
  ['spyMultiplier2', '間諜 2 票（%）', 0, 100],
  ['spyMultiplier3', '間諜 3 票（%）', 0, 100],
] as const;

export function readSchedule(form: FormData) {
  return {
    totalRounds: Number(form.get('totalRounds')),
    boardsPerRound: Number(form.get('boardsPerRound')),
  };
}

export function readScoring(form: FormData) {
  const result = jungleScoring.safeParse(
    Object.fromEntries(scoring.map(([key]) => [key, Number(form.get(key))])),
  );
  if (!result.success) throw new Error('請核對配分與倍率，勝分須 ≥ 和分 ≥ 負分。');
  return result.data;
}

export function readSettings(form: FormData) {
  const result = jungleSettings.safeParse({ ...readSchedule(form), ...readScoring(form) });
  if (!result.success) throw new Error('請核對圈數與每圈副數。');
  return result.data;
}

export function JungleFields({
  settings = jungleSettings.parse({}),
  section,
  disabled,
}: {
  settings?: Partial<JungleSettings>;
  section?: 'schedule' | 'scoring';
  disabled?: boolean;
}) {
  const fields =
    section === 'schedule' ? schedule : section === 'scoring' ? scoring : [...schedule, ...scoring];
  return (
    <div className="form-grid jungle-fields">
      {fields.map(([key, label, min, max]) => (
        <label key={key} className="field">
          {label}
          <input
            type="number"
            name={key}
            min={min}
            max={max}
            required
            disabled={disabled}
            defaultValue={settings[key]}
          />
        </label>
      ))}
    </div>
  );
}
