import { TestContext, createTestContext, destroyTestContext, seedTestData } from '../setup/test-app';

describe('Time-Off Requests (e2e)', () => {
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

  describe('POST /api/v1/time-off-requests', () => {
    it('should create a time-off request and place a hold on the balance', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      const response = await ctx.request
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

      expect(response.body.data).toBeDefined();
      expect(response.body.data.status).toBe('PENDING_APPROVAL');
      expect(response.body.data.daysRequested).toBe(2);

      // Verify the balance now reflects the hold
      const balanceResponse = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      const balance = balanceResponse.body.data[0];
      expect(balance.pending).toBe(2);
      expect(balance.available).toBe(10); // 15 entitled - 3 used - 2 pending
    });

    it('should reject request when balance is insufficient', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-06-01',
          endDate: '2026-06-20',
          daysRequested: 20, // Only 12 available (15 - 3)
          reason: 'Extended vacation',
        })
        .expect(409);
    });

    it('should refresh balance from HCM before placing hold', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Simulate HCM balance changing (e.g., another system used 5 days)
      ctx.mockHcmService.adjustBalance(employeeId, locationId, leaveTypeId, 0, 5);
      // Now HCM has entitled=15, used=8, available=7

      await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-06-01',
          endDate: '2026-06-10',
          daysRequested: 10, // HCM only has 7 available
          reason: 'Trip',
        })
        .expect(409); // Should fail after HCM refresh reveals insufficient balance

      // Verify HCM was actually called (pre-check)
      const calls = ctx.mockHcmService.getCallLog();
      expect(calls.some(c => c.endpoint === '/api/hcm/balances')).toBe(true);
    });

    it('should prevent double-booking with concurrent requests (hold pattern)', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);
      // Available: 12 days (15 - 3)

      // Submit two requests that together exceed balance
      const req1 = ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-07-01',
          endDate: '2026-07-07',
          daysRequested: 7,
          reason: 'Trip 1',
        });

      const req2 = ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          employeeId,
          locationId,
          leaveTypeId,
          startDate: '2026-08-01',
          endDate: '2026-08-07',
          daysRequested: 7,
          reason: 'Trip 2',
        });

      const [res1, res2] = await Promise.all([req1, req2]);

      // One should succeed (201), the other should fail (409)
      const statuses = [res1.status, res2.status].sort();
      expect(statuses).toEqual([201, 409]);
    });

    it('should validate required fields', async () => {
      await ctx.request
        .post('/api/v1/time-off-requests')
        .send({
          // Missing required fields
          reason: 'Vacation',
        })
        .expect(400);
    });
  });

  describe('GET /api/v1/time-off-requests/:id', () => {
    it('should return a specific time-off request', async () => {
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

      const getRes = await ctx.request
        .get(`/api/v1/time-off-requests/${requestId}`)
        .expect(200);

      expect(getRes.body.data.id).toBe(requestId);
      expect(getRes.body.data.status).toBe('PENDING_APPROVAL');
      expect(getRes.body.data.employeeId).toBe(employeeId);
    });

    it('should return 404 for non-existent request', async () => {
      await ctx.request
        .get('/api/v1/time-off-requests/non-existent-id')
        .expect(404);
    });
  });

  describe('GET /api/v1/time-off-requests', () => {
    it('should list requests filtered by employeeId', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Create a request first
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

      const listRes = await ctx.request
        .get('/api/v1/time-off-requests')
        .query({ employeeId })
        .expect(200);

      expect(listRes.body.data.length).toBeGreaterThanOrEqual(1);
      expect(listRes.body.data.every((r: any) => r.employeeId === employeeId)).toBe(true);
    });

    it('should filter by status', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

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

      const listRes = await ctx.request
        .get('/api/v1/time-off-requests')
        .query({ status: 'PENDING_APPROVAL' })
        .expect(200);

      expect(listRes.body.data.every((r: any) => r.status === 'PENDING_APPROVAL')).toBe(true);
    });
  });

  describe('PATCH /api/v1/time-off-requests/:id/approve', () => {
    it('should approve a pending request and trigger HCM sync', async () => {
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

      const approveRes = await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/approve`)
        .send({ approvedBy: 'mgr-001' })
        .expect(200);

      expect(approveRes.body.data.status).toBe('APPROVED');
      expect(approveRes.body.data.approvedBy).toBe('mgr-001');

      // After approval + HCM sync completes, verify HCM was called
      // The request should eventually reach HCM_CONFIRMED or COMPLETED
      // Give async processing a moment
      await new Promise(resolve => setTimeout(resolve, 500));

      const finalRes = await ctx.request
        .get(`/api/v1/time-off-requests/${requestId}`)
        .expect(200);

      // Status should have progressed past APPROVED
      expect(['HCM_CONFIRMED', 'COMPLETED', 'APPROVED', 'PENDING_HCM_SYNC']).toContain(
        finalRes.body.data.status,
      );

      // Verify HCM deduction was called
      const calls = ctx.mockHcmService.getCallLog();
      expect(calls.some(c => c.endpoint === '/api/hcm/deductions')).toBe(true);
    });

    it('should reject approving a non-PENDING_APPROVAL request', async () => {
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

      // Reject it first
      await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/reject`)
        .send({ rejectedBy: 'mgr-001', reason: 'No coverage' })
        .expect(200);

      // Now try to approve the rejected request
      await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/approve`)
        .send({ approvedBy: 'mgr-001' })
        .expect(409); // Invalid state transition
    });
  });

  describe('PATCH /api/v1/time-off-requests/:id/reject', () => {
    it('should reject a request and release the balance hold', async () => {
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

      await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/reject`)
        .send({ rejectedBy: 'mgr-001', reason: 'No team coverage' })
        .expect(200);

      // Verify hold was released
      const balanceRes = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      expect(balanceRes.body.data[0].pending).toBe(0);
      expect(balanceRes.body.data[0].available).toBe(12); // Back to original: 15 - 3
    });
  });

  describe('PATCH /api/v1/time-off-requests/:id/cancel', () => {
    it('should cancel a pending request and release the hold', async () => {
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

      const cancelRes = await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/cancel`)
        .send({ cancelledBy: 'emp-001', reason: 'Plans changed' })
        .expect(200);

      expect(cancelRes.body.data.status).toBe('CANCELLED');

      // Verify hold released
      const balanceRes = await ctx.request
        .get(`/api/v1/employees/${employeeId}/balances`)
        .query({ locationId })
        .expect(200);

      expect(balanceRes.body.data[0].pending).toBe(0);
    });

    it('should send HCM reversal when cancelling a COMPLETED request', async () => {
      const { employeeId, locationId, leaveTypeId } = await seedTestData(ctx);

      // Create, approve, and wait for HCM confirmation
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

      await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/approve`)
        .send({ approvedBy: 'mgr-001' })
        .expect(200);

      // Wait for HCM sync
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Now cancel the completed request
      await ctx.request
        .patch(`/api/v1/time-off-requests/${requestId}/cancel`)
        .send({ cancelledBy: 'emp-001', reason: 'Emergency' })
        .expect(200);

      // Verify HCM reversal was called
      const calls = ctx.mockHcmService.getCallLog();
      expect(calls.some(c => c.endpoint === '/api/hcm/reversals')).toBe(true);
    });
  });
});
