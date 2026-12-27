export const reportStatuses={new:'Новое',in_progress:'В работе',resolved:'Решено'};
export const reportImageLimit=4*1024*1024;
export const screenshotNames={'image/png':'screenshot.png','image/jpeg':'screenshot.jpg','image/webp':'screenshot.webp'};
export const reportVideoLimit=250*1024*1024;
export const reportBundleLimit=282*1024*1024;
export const reportMultipartLimit=32*1024*1024;
export const reportFileCount=10;
export const recordingNames={'video/mp4':'recording.mp4','video/quicktime':'recording.mov','video/webm':'recording.webm'};

export const reportCreationRestricted=['barista','cook','courier','other'];
export const canCreateReport=v=>Boolean(v?.staff_access&&(v.is_owner||!reportCreationRestricted.includes(v.role)));
