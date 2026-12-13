import { useT } from "@myrel/i18n/react";
import { type CloudNetwork, DEFAULT_CLOUD_HOSTS, parseCloudHosts } from "@myrel/protocol";
import { useEffect, useState } from "react";
import { Field, Notice, Select } from "./settings";

/**
 * What the project's cloud sandbox may reach on the Internet (ProjectSettings.cloudNetwork): anything,
 * or only the hosts coding needs and the ones listed here. The list saves when it loses focus.
 */
export function CloudNetworkField({ value, disabled, onChange }: { value: CloudNetwork; disabled: boolean; onChange: (next: CloudNetwork) => void }) {
  const t = useT();
  const saved = value.mode === "limited" ? value.hosts.join("\n") : "";
  const [text, setText] = useState(saved);
  const [invalid, setInvalid] = useState<string[]>([]);
  useEffect(() => setText(saved), [saved]);

  const commit = () => {
    const parsed = parseCloudHosts(text);
    if ("invalid" in parsed) return setInvalid(parsed.invalid);
    setInvalid([]);
    if (parsed.hosts.join("\n") !== saved) onChange({ mode: "limited", hosts: parsed.hosts });
  };

  return (
    <>
      <Field label={t("projectSettings.cloudNetwork")} hint={t("projectSettings.cloudNetworkHint")}>
        <Select
          value={value.mode}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value === "limited" ? { mode: "limited", hosts: value.mode === "limited" ? value.hosts : [] } : { mode: "open" })}
        >
          <option value="open">{t("projectSettings.cloudNetwork.open")}</option>
          <option value="limited">{t("projectSettings.cloudNetwork.limited")}</option>
        </Select>
      </Field>
      {value.mode === "limited" && (
        <Field label={t("projectSettings.cloudNetworkHosts")} hint={t("projectSettings.cloudNetworkHostsHint", { hosts: DEFAULT_CLOUD_HOSTS.join(", ") })}>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            disabled={disabled}
            rows={3}
            spellCheck={false}
            placeholder={"api.example.com\n*.example.org"}
            className="w-full resize-y rounded-lg border border-edge bg-raised px-3 py-2 font-mono text-sm text-fg outline-none placeholder:text-subtle focus:border-accent"
          />
          {invalid.length > 0 && <Notice>{t("projectSettings.cloudNetworkInvalid", { hosts: invalid.join(", ") })}</Notice>}
        </Field>
      )}
    </>
  );
}
