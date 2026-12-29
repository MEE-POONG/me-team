export const billingPlans = {
  free: { label: 'ฟรี', priceBaht: 0, projectLimit: 3, joinedLimit: 3, excludesCompleted: false },
  individual: { label: 'รายบุคคล', priceBaht: 59, projectLimit: 10, joinedLimit: null, excludesCompleted: true },
  team: { label: 'ทีม', priceBaht: 299, projectLimit: 50, joinedLimit: null, excludesCompleted: true },
  legacy_plus: { label: 'MeTeam Plus', priceBaht: 399, projectLimit: null, joinedLimit: null, excludesCompleted: false },
} as const;

export type CheckoutPlan = 'individual' | 'team';
export type AccountBillingPlan = 'free' | 'individual' | 'legacy_plus';
export type BillingPlan = keyof typeof billingPlans;
export type WorkspaceSubscription =
  | { plan: Exclude<BillingPlan, 'free'>; paidUntil: string }
  | { plan: 'team_lifetime' };

export const checkoutTermMonths = 1;
export const checkoutTermText = `ชำระครั้งเดียว ใช้ได้ ${checkoutTermMonths} เดือน ไม่ต่ออายุอัตโนมัติ`;

export const projectCreationQuotaCode = 'project_creation_quota';

export type ProjectCreationQuota = {
  workspaceName: string;
  plan: BillingPlan;
  createdProjects: number;
  projectLimit: number | null;
  lifetime: boolean;
};

export function creationLimitText(plan: BillingPlan) {
  const { projectLimit, excludesCompleted } = billingPlans[plan];
  if (projectLimit === null) return 'สร้างโปรเจกต์ได้ไม่จำกัด';
  return `สร้างได้ ${projectLimit} โปรเจกต์${plan === 'team' ? 'ต่อพื้นที่ทีม' : ''}${excludesCompleted ? ' ไม่นับโปรเจกต์ที่เสร็จ 100%' : ''}`;
}

export function joinedLimitText(plan: AccountBillingPlan) {
  const { joinedLimit } = billingPlans[plan];
  return joinedLimit === null ? 'เข้าร่วมโปรเจกต์ของผู้อื่นได้ไม่จำกัด' : `โควตาเข้าร่วมส่วนตัว ${joinedLimit} โปรเจกต์`;
}

export function checkoutPlanBenefits(plan: CheckoutPlan) {
  return [
    creationLimitText(plan),
    plan === 'team'
      ? 'สมาชิกใช้สิทธิ์ทีมเข้าร่วมโปรเจกต์ในพื้นที่'
      : joinedLimitText(plan),
  ];
}

export const teamProjectJoinText = 'สมาชิกที่เข้าร่วมโปรเจกต์ในทีมที่มีแพ็กเกจทีมใช้งานอยู่หรือ Pro ถาวรใช้สิทธิ์ทีม เมื่อแพ็กเกจหมดอายุ ระบบยังยกเว้นรายการที่บันทึกด้วยสิทธิ์ทีมตราบที่ยังเป็นสมาชิกทีมและร่วมโปรเจกต์ ผู้รับคำเชิญนอกทีมและผู้ที่เพิ่งเข้าร่วมโปรเจกต์หลังทีมหมดอายุใช้โควตาบัญชี';

export function remainingProjectSlots(used: number, limit: number | null) {
  return limit === null ? null : Math.max(0, limit - used);
}

export function projectCreationUsage(plan: BillingPlan, used: number, limit: number | null) {
  const label = billingPlans[plan].excludesCompleted ? 'โปรเจกต์ที่ยังไม่เสร็จ' : 'โปรเจกต์';
  if (limit === null) return `สร้างแล้ว ${used} ${label} · สร้างเพิ่มได้ไม่จำกัด`;
  const remaining = remainingProjectSlots(used, limit);
  return `ใช้ ${used}/${limit} ${label} · ${remaining ? `สร้างได้อีก ${remaining} โปรเจกต์` : 'โควตาเต็ม'}`;
}

export type BillingStatus = {
  plan: AccountBillingPlan;
  createdProjects: number;
  projectLimit: number | null;
  joinedProjects: number;
  joinedLimit: number | null;
  paidUntil: string | null;
  checkoutEnabled: boolean;
  checkoutProvider?: 'mecoin';
  team?: {
    workspaceId: string;
    name: string;
    createdProjects: number;
    projectLimit: number;
    paidUntil: string | null;
    lifetime: boolean;
    canCheckout: boolean;
    checkoutProvider?: 'mecoin';
  };
  checkoutConfirmed?: boolean;
  checkoutClosed?: 'failed' | 'expired' | 'cancelled' | 'refunded';
  checkoutWorkspaceMissing?: boolean;
};

export function activeBillingExpiry(value: unknown, now = Date.now()) {
  return typeof value === 'string' && Date.parse(value) > now ? value : null;
}

export function accountBillingPlan(account: { paidUntil?: unknown; individualPaidUntil?: unknown }, now = Date.now()): {
  plan: AccountBillingPlan;
  paidUntil: string | null;
} {
  const legacyExpiry = activeBillingExpiry(account.paidUntil, now);
  if (legacyExpiry) return { plan: 'legacy_plus', paidUntil: legacyExpiry };
  const individualExpiry = activeBillingExpiry(account.individualPaidUntil, now);
  return individualExpiry ? { plan: 'individual', paidUntil: individualExpiry } : { plan: 'free', paidUntil: null };
}
