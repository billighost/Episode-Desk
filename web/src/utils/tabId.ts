const existing = sessionStorage.getItem("episodeDeskTab");
export const DASHBOARD_TAB_ID: string = existing || crypto.randomUUID();

if (!existing) {
  sessionStorage.setItem("episodeDeskTab", DASHBOARD_TAB_ID);
}
document.documentElement.dataset.episodeDeskTab = DASHBOARD_TAB_ID;
