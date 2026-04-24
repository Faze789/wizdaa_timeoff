import { TestContext, createTestContext, destroyTestContext, seedTestData } from '../setup/test-app';

describe('Defensive Design (e2e)', () => {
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

  describe('Verify-After-Write: Silent HCM Failures', () => {
    it('should detect when HCM returns 200 but does not apply deduction', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Create and approve a request
      const createRes = await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-05-01',
          endDate: '2026-05-02',
          daysRequested: 2,
          reason: 'Vacation',
        })
        .expect(201);

      const requestId = createRes.body.data.id;

      // Set mock HCM to silent-failure mode BEFORE approval triggers deduction
      ctx.mockHcmService.setMode('silent-failure');

      await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/approve`)
        .send({ approvedBy: 'mgr-001' })
        .expect(200);

      // Wait for async HCM sync + verify-after-write
      await new Promise(resolve => setTimeout(resolve, 2000));

      // The request should be flagged as HCM_VERIFICATION_FAILED
      const getRes = await ctx.request
        .get(`/api/v1/time-off-requests/${requestId}`)
        .expect(200);

      expect(getRes.body.data.status).toBe('HCM_VERIFICATION_FAILED');
      expect(getRes.body.data.verifiedAfterSync).toBe(true);
      expect(getRes.body.data.verificationMatch).toBe(false);
    });

    it('should keep local hold when HCM verification fails', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      const createRes = await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-05-01',
          endDate: '2026-05-02',
          daysRequested: 2,
          reason: 'Vacation',
        })
        .expect(201);

      const requestId = createRes.body.data.id;
      ctx.mockHcmService.setMode('silent-failure');

      await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/approve`)
        .send({ approvedBy: 'mgr-001' })
        .expect(200);

      await new Promise(resolve => setTimeout(resolve, 2000));

      // Hold should still be in place (safety buffer)
      const balanceRes = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      expect(balanceRes.body.data[0].pending).toBe(2); // Hold maintained
    });
  });

  describe('Idempotency: Preventing Double Deductions', () => {
    it('should not double-deduct when HCM timeout triggers retry', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      const createRes = await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-05-01',
          endDate: '2026-05-02',
          daysRequested: 2,
          reason: 'Vacation',
        })
        .expect(201);

      const requestId = createRes.body.data.id;

      // First call to HCM will timeout, subsequent calls will succeed
      ctx.mockHcmService.setNextCallOverride('timeout');

      await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/approve`)
        .send({ approvedBy: 'mgr-001' })
        .expect(200);

      // Wait for timeout + retry
      await new Promise(resolve => setTimeout(resolve, 5000));

      // Verify balance: should only be deducted ONCE (2 days)
      const hcmBalances = ctx.mockHcmService.getAllBalances();
      const balance = hcmBalances.find(
        b => b.employeeId === employeeId && b.locationId === locationId,
      );
      expect(balance!.used).toBe(5); // original 3 + 2 deducted (NOT 3 + 4)
    });
  });

  describe('HCM Error Handling', () => {
    it('should handle HCM returning 500 during request creation gracefully', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      ctx.mockHcmService.setMode('error-500');

      // Request creation should still work (using cached balance) or fail gracefully
      const res = await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-05-01',
          endDate: '2026-05-02',
          daysRequested: 2,
          reason: 'Vacation',
        });

      // Either 201 (used cached balance, degraded mode) or 502 (HCM unavailable)
      expect([201, 502]).toContain(res.status);
    });

    it('should handle HCM timeout during deduction with retry', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      const createRes = await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-05-01',
          endDate: '2026-05-02',
          daysRequested: 2,
          reason: 'Vacation',
        })
        .expect(201);

      const requestId = createRes.body.data.id;

      // Timeout on first deduction attempt, then normal
      ctx.mockHcmService.setNextCallOverride('timeout');

      await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/approve`)
        .send({ approvedBy: 'mgr-001' })
        .expect(200);

      // Wait for retry
      await new Promise(resolve => setTimeout(resolve, 5000));

      const getRes = await ctx.request
        .get(`/api/v1/time-off-requests/${requestId}`)
        .expect(200);

      // Should eventually succeed via retry
      expect(['HCM_CONFIRMED', 'COMPLETED']).toContain(getRes.body.data.status);
    });

    it('should mark request as HCM_REJECTED when HCM returns error on deduction', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Seed with very low balance so HCM will reject
      ctx.mockHcmService.seedBalance(employeeId, locationId, leaveTypeId, 5, 4);
      // Only 1 day available in HCM

      const createRes = await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-05-01',
          endDate: '2026-05-02',
          daysRequested: 2, // More than HCM has
          reason: 'Vacation',
        });

      // Might fail at creation (if HCM pre-check catches it) or at approval
      if (createRes.status === 201) {
        const requestId = createRes.body.data.id;

        await ctx.request
          .patch(`/api/v1/time-off-requests/${requestId}/approve`)
          .send({ approvedBy: 'mgr-001' })
          .expect(200);

        await new Promise(resolve => setTimeout(resolve, 2000));

        const getRes = await ctx.request
          .get(`/api/v1/time-off-requests/${requestId}`)
          .expect(200);

        expect(getRes.body.data.status).toBe('HCM_REJECTED');
      }
      // If creation itself failed with 409, that's also correct (pre-check caught it)
    });
  });

  describe('Circuit Breaker', () => {
    it('should degrade gracefully when HCM is consistently failing', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Trigger enough failures to open the circuit breaker
      ctx.mockHcmService.setMode('error-500');

      // Make several requests to trip the circuit breaker
      for (let i = 0; i < 6; i++) {
        await ctx.request
          .get(`/api/v1/employees/${employeeId}/balances`)
          .query({ locationId, forceRefresh: 'true' });
      }

      // Now switch HCM back to normal, but circuit breaker should be open
      ctx.mockHcmService.setMode('normal');

      // Service should still respond (using cached data)
      const res = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId });

      // Should not be a 500 — should degrade gracefully
      expect([200, 502]).toContain(res.status);
      if (res.status === 200) {
        // Should indicate data is stale
        expect(res.body.data[0].syncStatus).not.toBe('SYNCED');
      }
    });
  });

  describe('Audit Trail', () => {
    it('should record balance mutations in audit log', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Create a request (triggers hold placement → audit entry)
      const createRes = await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-05-01',
          endDate: '2026-05-02',
          daysRequested: 2,
          reason: 'Vacation',
        })
        .expect(201);

      // Get the balance ID to query audit log
      const balanceRes = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      const balanceId = balanceRes.body.data[0].id;

      // Query audit log (this endpoint is defined in our API contract)
      const auditRes = await ctx.request
        .get(`/api/v1/balances/${balanceId}/audit`)
        .expect(200);

      expect(auditRes.body.data.length).toBeGreaterThanOrEqual(1);
      expect(auditRes.body.data[0].changeSource).toBe('REQUEST_CREATED');
    });
  });
});
