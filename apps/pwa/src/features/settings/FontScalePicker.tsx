import type { FontScale } from '@home-health/contracts';

const choices: readonly [FontScale, string][] = [['system', '跟随系统'], ['standard', '标准'], ['large', '大号'], ['extra_large', '特大号']];

export function FontScalePicker({ value, onChange }: { readonly value: FontScale; readonly onChange: (value: FontScale) => void }) {
  return <fieldset className="settings-picker"><legend>字体大小</legend>{choices.map(([choice, label]) => <label key={choice}><input type="radio" name="font-scale" checked={value === choice} onChange={() => onChange(choice)} />{label}</label>)}</fieldset>;
}
