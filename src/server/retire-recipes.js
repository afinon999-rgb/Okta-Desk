// The same worker can serve more than one database. Cache only completed transactions.
const retired = new WeakSet();
const marker = 'local-recipes-retired-v1';
const recipeIds = "SELECT id FROM materials WHERE kind='recipe'";

export async function retireLocalRecipes(db) {
  if (retired.has(db)) return;
  if (!await db.prepare('SELECT id FROM settings WHERE id=?').bind(marker).first()) {
    const isRecipe = `(json_extract(item.value,'$.source')='catalog' OR
      (json_extract(item.value,'$.source')='team' AND json_extract(item.value,'$.id') IN (${recipeIds})))`;
    await db.batch([
      db.prepare(`UPDATE home_material_selections SET selection=(
        SELECT json_group_array(json(CASE WHEN ${isRecipe} THEN NULL ELSE item.value END))
        FROM json_each(selection) AS item), version=version+1
        WHERE EXISTS(SELECT 1 FROM json_each(selection) AS item WHERE ${isRecipe})`),
      db.prepare(`UPDATE messages SET material_id=NULL WHERE material_id IN (${recipeIds})`),
      db.prepare(`UPDATE tasks SET material_id=NULL WHERE material_id IN (${recipeIds})`),
      db.prepare(`DELETE FROM files WHERE material_id IN (${recipeIds})`),
      db.prepare("DELETE FROM materials WHERE kind='recipe'"),
      db.prepare('DELETE FROM recipe_edits'),
      db.prepare('INSERT OR IGNORE INTO settings(id) VALUES(?)').bind(marker)
    ]);
  }
  retired.add(db);
}
