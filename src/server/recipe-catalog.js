import {check} from './common.js';
import {requireMaterialWriter} from './material-access.js';
import {scheduleRecipeArea} from '../roles.js';

// Keep older installed clients and saved links working while the catalog is empty.
export async function readRecipeCatalog(db, viewer, params) {
  check(viewer.staff_access && viewer.active_format === 'brew' && viewer.role !== 'assistant' && scheduleRecipeArea(viewer) !== 'none', 'Нет доступа к техкартам.', 403);
  if (params.has('search')) {
    check(params.get('search').length <= 150, 'Сократите поисковый запрос.');
    return {regions: {kmv: {total: 0, matches: []}, moscow: {total: 0, matches: []}}};
  }
  check(['kmv', 'moscow'].includes(params.get('zone')), 'Выберите регион техкарт.');
  check(!params.has('id'), 'Техкарта удалена.', 404);
  return {cards: [], hasArchive: false};
}

export async function editRecipe(db, viewer) {
  requireMaterialWriter(viewer);
  check(false, 'Техкарта удалена.', 404);
}
