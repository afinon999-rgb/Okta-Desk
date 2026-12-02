import {sqliteTable,text} from 'drizzle-orm/sqlite-core';

// The original provider ID and mailbox are not retained in the access block.
export const accountRemovals=sqliteTable('account_removals',{
  identity_digest:text().primaryKey()
});
