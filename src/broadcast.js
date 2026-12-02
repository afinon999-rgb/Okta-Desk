export const newsDesk = 'lead:brew:news';
export const announcementRoom = 'announcements';
export const isNewsDesk = topic => topic.id === newsDesk && topic.kind === 'lead';
