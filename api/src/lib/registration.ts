type FieldValues = Record<string, unknown> | null | undefined;

type RegistrationRow = {
  full_name?: string | null;
  email?: string | null;
  mobile?: string | null;
  city?: string | null;
  field_values?: FieldValues;
};

function pickString(fv: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const raw = fv[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return null;
}

/** Find a name from any field_values key that looks like a name field. */
function pickNameFromFields(fv: Record<string, unknown>): string | null {
  const direct = pickString(fv, ["full_name", "name", "participant_name", "your_name"]);
  if (direct) return direct;

  for (const [key, raw] of Object.entries(fv)) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const k = key.toLowerCase();
    if (k.includes("name") && !k.includes("user") && !k.includes("event")) {
      return raw.trim();
    }
  }
  return null;
}

export function parseFieldValues(field_values: FieldValues): Record<string, unknown> {
  if (!field_values || typeof field_values !== "object" || Array.isArray(field_values)) {
    return {};
  }
  return field_values as Record<string, unknown>;
}

/** Resolve participant columns with field_values fallbacks (custom form keys). */
export function resolveParticipant(reg: RegistrationRow) {
  const fv = parseFieldValues(reg.field_values);

  return {
    full_name:
      (reg.full_name && reg.full_name.trim()) ||
      pickNameFromFields(fv) ||
      null,
    email:
      (reg.email && reg.email.trim()) ||
      pickString(fv, ["email", "email_address"]) ||
      null,
    mobile:
      (reg.mobile && reg.mobile.trim()) ||
      pickString(fv, ["mobile", "phone", "mobile_number", "contact", "emergency_contact"]) ||
      null,
    city:
      (reg.city && reg.city.trim()) ||
      pickString(fv, ["city", "location"]) ||
      null,
  };
}

export function resolveParticipantDisplayName(reg: RegistrationRow): string {
  return resolveParticipant(reg).full_name || "Participant";
}
