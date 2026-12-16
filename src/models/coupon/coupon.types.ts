export interface CouponRuleDTO {
  type: string;
  config: Record<string, unknown>;
}

export interface CouponDTO {
  id: string;
  code: string;
  description: string | null;
  isActive: boolean;
  rules: CouponRuleDTO[];
  /**
   * The rulebook this code is backed by, and the published version governing it
   * (#830).
   *
   * Both are on the payload because without them two coupons with identical
   * DTOs behave differently: with a published version, `rules` above is a
   * RETAINED column that decides nothing and the terms live on the version.
   * `rulebookPublishedVersionId: null` is the only state in which `rules` is
   * what the cart evaluates.
   */
  rulebookId: string;
  rulebookPublishedVersionId: string | null;
  timesUsed: number;
  createdAt: string;
  updatedAt: string;
}
