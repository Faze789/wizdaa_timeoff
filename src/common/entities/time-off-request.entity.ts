import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Employee } from './employee.entity';
import { Location } from './location.entity';
import { LeaveType } from './leave-type.entity';
import { Balance } from './balance.entity';

@Entity('time_off_requests')
export class TimeOffRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Employee, (employee) => employee.timeOffRequests)
  @JoinColumn({ name: 'employeeId' })
  employee: Employee;

  @Column()
  employeeId: string;

  @ManyToOne(() => Location)
  @JoinColumn({ name: 'locationId' })
  location: Location;

  @Column()
  locationId: string;

  @ManyToOne(() => LeaveType)
  @JoinColumn({ name: 'leaveTypeId' })
  leaveType: LeaveType;

  @Column()
  leaveTypeId: string;

  @ManyToOne(() => Balance)
  @JoinColumn({ name: 'balanceId' })
  balance: Balance;

  @Column()
  balanceId: string;

  @Column()
  startDate: string;

  @Column()
  endDate: string;

  @Column({ type: 'real' })
  daysRequested: number;

  @Column({ nullable: true })
  reason: string;

  @Column({ default: 'PENDING_APPROVAL' })
  status: string;

  @Column({ unique: true })
  idempotencyKey: string;

  @Column({ nullable: true })
  hcmConfirmationId: string;

  @Column({ nullable: true })
  hcmSyncedAt: Date;

  @Column({ default: false })
  verifiedAfterSync: boolean;

  @Column({ nullable: true })
  verificationMatch: boolean;

  @Column()
  createdBy: string;

  @Column({ nullable: true })
  approvedBy: string;

  @Column({ nullable: true })
  approvedAt: Date;

  @Column({ nullable: true })
  rejectionReason: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
