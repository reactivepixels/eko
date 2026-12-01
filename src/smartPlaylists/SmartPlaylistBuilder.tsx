import { useState } from "react";
import { useSmartPlaylistStore } from "./useSmartPlaylistStore";
import {
  RULE_FIELD_LABELS,
  SORT_LABELS,
  FIELDS_WITH_TEXT_VALUE,
  FIELDS_WITH_NUMBER_VALUE,
  FIELDS_BOOLEAN,
  FIELDS_WITH_RANGE,
  type SmartPlaylistDef,
  type SmartRule,
  type RuleField,
} from "./smartPlaylist";

// Meaningful filters first; "Random sample" last, so the dropdown reads as a list of
// smart filters with shuffle as a deliberate opt-in rather than the default face.
const RULE_FIELDS: RuleField[] = [
  "recentlyAdded",
  "starred",
  "frequent",
  "genre",
  "artist",
  "albumArtist",
  "yearRange",
  "decade",
  "ratingMin",
  "playCountMin",
  "random",
];

// ---- Rule row ---------------------------------------------------------------

function RuleRow({
  rule,
  onUpdate,
  onRemove,
  showRemove,
}: {
  rule: SmartRule;
  onUpdate: (patch: Partial<SmartRule>) => void;
  onRemove: () => void;
  showRemove: boolean;
}) {
  const isBoolean = FIELDS_BOOLEAN.has(rule.field);
  const hasText = FIELDS_WITH_TEXT_VALUE.has(rule.field);
  const hasNumber = FIELDS_WITH_NUMBER_VALUE.has(rule.field);
  const hasRange = FIELDS_WITH_RANGE.has(rule.field);

  return (
    <div className="sp-rule-row">
      {/* Field selector */}
      <select
        className="sp-select"
        value={rule.field}
        onChange={(e) => {
          const field = e.target.value as RuleField;
          onUpdate({ field, value: undefined, value2: undefined });
        }}
      >
        {RULE_FIELDS.map((f) => (
          <option key={f} value={f}>
            {RULE_FIELD_LABELS[f]}
          </option>
        ))}
      </select>

      {/* Value input(s) */}
      {!isBoolean && hasText && (
        <input
          className="sp-input"
          type="text"
          placeholder="value…"
          value={String(rule.value ?? "")}
          onChange={(e) => onUpdate({ value: e.target.value })}
        />
      )}
      {!isBoolean && hasNumber && !hasRange && (
        <input
          className="sp-input sp-input--number"
          type="number"
          placeholder={rule.field === "random" ? "count" : "value"}
          value={rule.value === undefined ? "" : String(rule.value)}
          onChange={(e) =>
            onUpdate({ value: e.target.value === "" ? undefined : Number(e.target.value) })
          }
        />
      )}
      {hasRange && (
        <>
          <input
            className="sp-input sp-input--number"
            type="number"
            placeholder="from year"
            value={rule.value === undefined ? "" : String(rule.value)}
            onChange={(e) =>
              onUpdate({ value: e.target.value === "" ? undefined : Number(e.target.value) })
            }
          />
          <span className="sp-rule-to">–</span>
          <input
            className="sp-input sp-input--number"
            type="number"
            placeholder="to year"
            value={rule.value2 === undefined ? "" : String(rule.value2)}
            onChange={(e) =>
              onUpdate({ value2: e.target.value === "" ? undefined : Number(e.target.value) })
            }
          />
        </>
      )}
      {isBoolean && <span className="sp-rule-boolean-label">all matching</span>}

      {/* Remove button */}
      {showRemove && (
        <button className="sp-remove-btn" onClick={onRemove} title="Remove rule">
          ×
        </button>
      )}
    </div>
  );
}

// ---- Builder ----------------------------------------------------------------

export function SmartPlaylistBuilder({
  def,
  onSave,
  onCancel,
}: {
  def: SmartPlaylistDef;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { updateEditing, addRule, removeRule, updateRule } = useSmartPlaylistStore();
  const [previewing, setPreviewing] = useState(false);
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const { previewCount: fetchPreviewCount } = useSmartPlaylistStore();

  const handlePreview = async () => {
    setPreviewing(true);
    setPreviewCount(null);
    try {
      const count = await fetchPreviewCount(def);
      setPreviewCount(count);
    } catch {
      setPreviewCount(0);
    } finally {
      setPreviewing(false);
    }
  };

  // Newly-added rules default to a genre filter (invites a value) rather than "random".
  const defaultRule: SmartRule = { field: "genre" };

  return (
    <div className="view sp-builder">
      {/* Back */}
      <div className="back" onClick={onCancel}>
        ‹ Smart Playlists
      </div>

      {/* Name */}
      <div className="sp-builder-section">
        <label className="sp-label">NAME</label>
        <input
          className="sp-name-input"
          type="text"
          value={def.name}
          onChange={(e) => updateEditing({ name: e.target.value })}
          placeholder="Playlist name…"
          spellCheck={false}
        />
      </div>

      {/* Combiner */}
      <div className="sp-builder-section sp-builder-row">
        <label className="sp-label">MATCH</label>
        <div className="sp-seg">
          {(["AND", "OR"] as const).map((c) => (
            <button
              key={c}
              className={`seg-btn${def.combiner === c ? " on" : ""}`}
              onClick={() => updateEditing({ combiner: c })}
            >
              {c === "AND" ? "All rules" : "Any rule"}
            </button>
          ))}
        </div>
      </div>

      {/* Rules */}
      <div className="sp-builder-section">
        <label className="sp-label">RULES</label>
        <div className="sp-rules">
          {def.rules.map((rule, i) => (
            <RuleRow
              key={i}
              rule={rule}
              onUpdate={(patch) => updateRule(i, patch)}
              onRemove={() => removeRule(i)}
              showRemove={def.rules.length > 1}
            />
          ))}
          <button className="sp-add-rule-btn" onClick={() => addRule({ ...defaultRule })}>
            + Add rule
          </button>
        </div>
      </div>

      {/* Sort */}
      <div className="sp-builder-section sp-builder-row">
        <label className="sp-label">SORT BY</label>
        <select
          className="sp-select"
          value={def.sort}
          onChange={(e) => updateEditing({ sort: e.target.value as SmartPlaylistDef["sort"] })}
        >
          {(Object.keys(SORT_LABELS) as SmartPlaylistDef["sort"][]).map((k) => (
            <option key={k} value={k}>
              {SORT_LABELS[k]}
            </option>
          ))}
        </select>
      </div>

      {/* Limit */}
      <div className="sp-builder-section sp-builder-row">
        <label className="sp-label">LIMIT</label>
        <input
          className="sp-input sp-input--number"
          type="number"
          min={1}
          max={500}
          value={def.limit}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10);
            if (!isNaN(v) && v > 0) updateEditing({ limit: Math.min(500, v) });
          }}
        />
        <span className="sp-label-suffix">tracks</span>
      </div>

      {/* Preview */}
      <div className="sp-builder-section sp-builder-row">
        <button
          className="btn ghost sp-preview-btn"
          onClick={() => void handlePreview()}
          disabled={previewing}
        >
          {previewing ? "Checking…" : "Preview count"}
        </button>
        {previewCount !== null && !previewing && (
          <span className="sp-preview-count">{previewCount} tracks</span>
        )}
      </div>

      {/* Save / Cancel */}
      <div className="sp-builder-footer">
        <button className="btn" onClick={onSave} disabled={!def.name.trim()}>
          Save playlist
        </button>
        <button className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
