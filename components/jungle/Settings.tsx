import { jungleSettings, type JungleSettings } from '@/lib/jungle';

const fields = [
  ['totalRounds', '圈數', 1, 32],
  ['boardsPerRound', '每圈副數', 1, 16],
  ['winPoints', '勝分', 0, 10000],
  ['tiePoints', '和分', 0, 10000],
  ['lossPoints', '負分', 0, 10000],
  ['correctAccusationBonus', '指認正確加分', 0, 10000],
  ['spyMultiplier0', '間諜 0 票（%）', 0, 100],
  ['spyMultiplier1', '間諜 1 票（%）', 0, 100],
  ['spyMultiplier2', '間諜 2 票（%）', 0, 100],
  ['spyMultiplier3', '間諜 3 票（%）', 0, 100],
] as const;

export function readSettings(form: FormData) {
  const result = jungleSettings.safeParse(
    Object.fromEntries(fields.map(([key]) => [key, Number(form.get(key))])),
  );
  if (!result.success) throw new Error('請核對圈數、副數、配分與倍率，勝分須 ≥ 和分 ≥ 負分。');
  return result.data;
}

export function JungleFields({ settings = jungleSettings.parse({}) }: { settings?: JungleSettings }) {
  return (
    <div className="form-grid jungle-fields">
      {fields.map(([key, label, min, max]) => (
        <label key={key} className="field">
          {label}
          <input type="number" name={key} min={min} max={max} required defaultValue={settings[key]} />
        </label>
      ))}
    </div>
  );
}
