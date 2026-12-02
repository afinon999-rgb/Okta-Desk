import {changes,check,list} from './common.js';
import {materialWriterArgs,materialWriterWhere,recheckMaterialWriter,requireMaterialWriter} from './material-access.js';

const eligible = "workspace='brew' AND sample=0 AND kind IN ('guide','checklist')";
const fields = 'id,title,area,kind';
const slots = 3;

export async function homeMaterials(db, viewer) {
  check(viewer.staff_access && viewer.active_format === 'brew' && viewer.role !== 'assistant', 'Нет доступа к материалам.', 403);
  const saved = await db.prepare("SELECT selection,version FROM home_material_selections WHERE workspace='brew'").first();
  const refs = saved ? JSON.parse(saved.selection) : [];
  const ids = refs.filter(ref => ref?.source === 'team').map(ref => ref.id);
  const [selected, defaults] = await Promise.all([
    ids.length ? list(db.prepare(`SELECT ${fields} FROM materials WHERE ${eligible} AND id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids))) : [],
    list(db.prepare(`SELECT ${fields} FROM materials WHERE ${eligible} ORDER BY updated_at DESC,id LIMIT ?`).bind(slots))
  ]);
  const byId = new Map(selected.map(card => [card.id,card]));
  const chosen = Array.from({length:slots}, (_, i) => refs[i]?.source === 'team' && byId.get(refs[i].id));
  const used = new Set(chosen.filter(Boolean).map(card => card.id));
  const remaining = defaults.filter(card => !used.has(card.id));
  const cards = chosen.flatMap((card, i) => {
    const item = card || remaining.shift();
    return item ? [{...item,source:'team',slot:i+1,version:saved?.version || 0}] : [];
  });
  return {cards};
}

export async function saveHomeMaterial(db, viewer, b) {
  requireMaterialWriter(viewer);
  check(Number.isInteger(b.slot) && b.slot >= 1 && b.slot <= slots && Number.isSafeInteger(b.version) && b.version >= 0, 'Выберите место в подборке.');
  check(b.source === 'team' && typeof b.id === 'string' && b.id.length > 0 && b.id.length <= 100, 'Этот материал недоступен для главной.', 404);
  const {cards} = await homeMaterials(db, viewer);
  const old = cards.find(card => card.slot === b.slot);
  check(old && old.version === b.version, 'Подборка уже обновилась. Откройте её ещё раз.', 409);
  requireMaterialWriter(viewer, old.area);
  const next = await db.prepare(`SELECT id,area FROM materials WHERE id=? AND ${eligible}`).bind(b.id).first();
  check(next, 'Этот материал недоступен для главной.', 404);
  requireMaterialWriter(viewer,next.area);
  check(!cards.some(card => card.slot !== b.slot && card.id === b.id), 'Этот материал уже есть на главной.', 409);
  const refs = Array.from({length:slots}, (_,i) => {
    const card = i + 1 === b.slot ? next : cards.find(c => c.slot === i + 1);
    return card ? {id:card.id,source:'team'} : null;
  });
  const guard = ` AND EXISTS(SELECT 1 FROM materials WHERE id=? AND area=? AND ${eligible})`;
  const result = await db.prepare("INSERT INTO home_material_selections(workspace,selection,version) SELECT 'brew',?,? WHERE " +
    materialWriterWhere + guard + guard + ' ON CONFLICT(workspace) DO UPDATE SET selection=excluded.selection,version=excluded.version WHERE home_material_selections.version=?')
    .bind(JSON.stringify(refs), b.version+1, ...materialWriterArgs(viewer), old.id, old.area, next.id, next.area, b.version).run();
  if (!changes(result)) {
    await recheckMaterialWriter(db,viewer);
    check(false,'Подборка или материал уже изменились. Откройте подборку ещё раз.',409);
  }
  return homeMaterials(db, viewer);
}
