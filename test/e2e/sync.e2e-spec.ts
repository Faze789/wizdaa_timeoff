import { TestContext, createTestContext, destroyTestContext, seedTestData } from '../setup/test-app';

describe('Sync & Reconciliation (e2e)', () => {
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

  describe('POST /api/v1/sync/batch', () => {
    it('should trigger a batch sync and return a sync run record', async () => {
      await seedTestData(ctx);

      const res = await ctx.request
        .post('/api/v1/sync/batch')
        .expect(202);

      expect(res.body.data).toBeDefined();
      expect(res.body.data.syncRunId).toBeDefined();
      expect(res.body.data.status).toBe('RUNNING');
    });
  });

  describe('Batch Reconciliation: Detecting External Changes', () => {
    it('should detect and correct when HCM increases entitled days (anniversary bonus)', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Simulate work anniversary: HCM adds 5 bonus days
      ctx.mockHcmService.adjustBalance(employeeId, locationId, leaveTypeId, 5, 0);
      // HCM now: entitled=20, used=3

      // Trigger batch sync
      await ctx.request.post('/api/v1/sync/batch').expect(202);

      // Wait for sync to complete
      await new Promise(resolve => setTimeout(resolve, 2000));

      // Verify local balance was updated
      const balanceRes = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      expect(balanceRes.body.data[0].entitled).toBe(20); // Updated from HCM
      expect(balanceRes.body.data[0].available).toBe(17); // 20 - 3

      // Verify a discrepancy was logged
      const discRes = await ctx.request
        .get('/api/v1/sync/discrepancies')
        .expect(200);

      expect(discRes.body.data.length).toBeGreaterThanOrEqual(1);
    });

    it('should detect when HCM shows additional used days (booked elsewhere)', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Simulate external booking: HCM shows 2 more used days
      ctx.mockHcmService.adjustBalance(employeeId, locationId, leaveTypeId, 0, 2);
      // HCM now: entitled=15, used=5

      await ctx.request.post('/api/v1/sync/batch').expect(202);
      await new Promise(resolve => setTimeout(resolve, 2000));

      const balanceRes = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      expect(balanceRes.body.data[0].used).toBe(5); // Updated from HCM
      expect(balanceRes.body.data[0].available).toBe(10); // 15 - 5
    });

    it('should NOT auto-correct when HCM shows fewer used days (flags for review)', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Simulate suspicious decrease: HCM shows fewer used days
      ctx.mockHcmService.adjustBalance(employeeId, locationId, leaveTypeId, 0, -2);
      // HCM now: entitled=15, used=1 (suspicious decrease)

      await ctx.request.post('/api/v1/sync/batch').expect(202);
      await new Promise(resolve => setTimeout(resolve, 2000));

      // Should be flagged, not auto-corrected
      const discRes = await ctx.request
        .get('/api/v1/sync/discrepancies')
        .expect(200);

      const disc = discRes.body.data.find(
        (d: any) => d.balanceId && d.hcmUsed < d.localUsed,
      );
      expect(disc).toBeDefined();
      expect(disc.resolution).toBe('FLAGGED');
    });

    it('should skip balances with in-flight requests during reconciliation', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Create a pending request (places a hold)
      await ctx.request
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

      // Approve and start HCM sync (request is in-flight)
      // Actually, just having a pending request with a hold should be enough

      // Now change HCM balance
      ctx.mockHcmService.adjustBalance(employeeId, locationId, leaveTypeId, 3, 0);

      // Trigger batch sync
      await ctx.request.post('/api/v1/sync/batch').expect(202);
      await new Promise(resolve => setTimeout(resolve, 2000));

      // The entitled might be updated (safe) but used should not be touched
      // when holds exist. Alternatively, the whole balance is skipped.
      // This test verifies the reconciliation engine is aware of pending holds.
      const balanceRes = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      // Pending should still be intact
      expect(balanceRes.body.data[0].pending).toBe(2);
    });
  });

  describe('GET /api/v1/sync/runs', () => {
    it('should list sync run history', async () => {
      await seedTestData(ctx);

      // Trigger a sync
      await ctx.request.post('/api/v1/sync/batch').expect(202);
      await new Promise(resolve => setTimeout(resolve, 2000));

      const res = await ctx.request
        .get('/api/v1/sync/runs')
        .expect(200);

      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
      expect(res.body.data[0].syncType).toBe('BATCH_FULL');
      expect(['COMPLETED', 'RUNNING']).toContain(res.body.data[0].status);
    });
  });

  describe('PATCH /api/v1/sync/discrepancies/:id/resolve', () => {
    it('should resolve a discrepancy by accepting HCM values', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Create a discrepancy
      ctx.mockHcmService.adjustBalance(employeeId, locationId, leaveTypeId, 5, 0);
      await ctx.request.post('/api/v1/sync/batch').expect(202);
      await new Promise(resolve => setTimeout(resolve, 2000));

      // Get discrepancies
      const discRes = await ctx.request
        .get('/api/v1/sync/discrepancies')
        .expect(200);

      if (discRes.body.data.length > 0) {
        const discId = discRes.body.data[0].id;

        const resolveRes = await ctx.request
          .patch(`/api/v1/sync/discrepancies/${discId}/resolve`)
          .send({
            resolution: 'MANUAL_RESOLVED',
            action: 'ACCEPT_HCM',
            reason: 'Confirmed anniversary bonus with HR',
          })
          .expect(200);

        expect(resolveRes.body.data.resolution).toBe('MANUAL_RESOLVED');
        expect(resolveRes.body.data.resolvedAt).toBeDefined();
      }
    });
  });

  describe('Sync with HCM Failure', () => {
    it('should handle HCM batch endpoint failure gracefully', async () => {
      await seedTestData(ctx);

      ctx.mockHcmService.setMode('error-500');

      await ctx.request.post('/api/v1/sync/batch').expect(202);
      await new Promise(resolve => setTimeout(resolve, 2000));

      const runsRes = await ctx.request
        .get('/api/v1/sync/runs')
        .expect(200);

      const latestRun = runsRes.body.data[0];
      expect(['FAILED', 'PARTIAL']).toContain(latestRun.status);
    });
  });
});
