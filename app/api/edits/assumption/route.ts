// POST /api/edits/assumption  { key, value: number }  or  { key, valueText: string }
import { ValidationError, updateAssumption } from '@/lib/edits';
import { checkValue, editRoute, onlyKeys, requireString } from '../../_lib/http';

export const dynamic = 'force-dynamic';

export const POST = editRoute(async (body) => {
  onlyKeys(body, ['key', 'value', 'valueText']);
  const key = requireString(body, 'key', 80);
  const hasValue = body.value !== undefined && body.value !== null;
  const hasText = body.valueText !== undefined && body.valueText !== null;
  if (hasValue === hasText) throw new ValidationError('Send either value (a number) or valueText (text), not both and not neither.', hasValue ? 'valueText' : 'value');
  if (hasValue) checkValue(body.value, 'number', 'value', 'value');
  if (hasText) checkValue(body.valueText, 'text', 'valueText', 'valueText');
  return updateAssumption(hasValue ? { key, value: body.value as number } : { key, valueText: body.valueText as string });
});
