import { TestContext, createTestContext, destroyTestContext, seedTestData } from '../setup/test-app';

describe('Balances (e2e)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  afterAll(async () => {
    await destroyTestContext(ctx);
  });

  beforeEach(() => {
    ctx.mockHcmService.reset();
  });

  describe('GET /api/v1/employees/:employeeId/balances', () => {
    it('should return all balances for an employee', async () => {
      const { employeeId, locationId } = await seedTestData(ctx);

      const res = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .expect(200);

      expect(res.body.data).toBeDefined();
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);

      const balance = res.body.data[0];
      expect(balance.employeeId).toBe(employeeId);
      expect(balance.entitled).toBeDefined();
      expect(balance.used).toBeDefined();
      expect(balance.pending).toBeDefined();
      expect(balance.available).toBeDefined();
      expect(balance.syncStatus).toBeDefined();
      expect(balance.lastSyncedAt).toBeDefined();
    });

    it('should filter balances by locationId', async () => {
      const { employeeId, locationId } = await seedTestData(ctx);

      const res = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].locationId).toBe(locationId);
    });

    it('should show correct available balance after holds', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Create a request to place a hold
      await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-05-01',
          endDate: '2026-05-03',
          daysRequested: 3,
          reason: 'Vacation',
        })
        .expect(201);

      const res = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      const balance = res.body.data[0];
      expect(balance.entitled).toBe(15);
      expect(balance.used).toBe(3);
      expect(balance.pending).toBe(3);
      expect(balance.available).toBe(9); // 15 - 3 - 3
    });

    it('should refresh balance from HCM when forceRefresh=true', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Externally change HCM balance (simulate anniversary bonus)
      ctx.mockHcmService.adjustBalance(employeeId, locationId, leaveTypeId, 5, 0);
      // HCM now has entitled=20, used=3

      const res = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId, forceRefresh: 'true' })
        .expect(200);

      // After force refresh, local cache should reflect HCM's new entitled
      expect(res.body.data[0].entitled).toBe(20);
      expect(res.body.data[0].available).toBe(17); // 20 - 3
    });

    it('should include staleness indicator', async () => {
      const { employeeId, locationId } = await seedTestData(ctx);

      const res = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      const balance = res.body.data[0];
      expect(typeof balance.isFresh).toBe('boolean');
      expect(balance.syncStatus).toBeDefined();
    });
  });
});
