import { Toggle, ToggleGroup } from "../ui/toggle-group";

export function SwarmFilterTabs<Value extends string>({
  label,
  value,
  options,
  onChange,
  ...props
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<{ value: Value; label: string; count: number }>;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <ToggleGroup
      {...props}
      aria-label={label}
      value={[value]}
      onValueChange={([next]) => {
        const option = options.find((item) => item.value === next);
        if (option) onChange(option.value);
      }}
      className="max-w-full flex-wrap"
    >
      {options.map((option) => (
        <Toggle key={option.value} value={option.value}>
          <span>{option.label}</span>
          <span className="text-2xs font-normal text-muted-foreground tabular-nums">
            {option.count}
          </span>
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
