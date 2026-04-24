import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  Unique,
} from 'typeorm';
import { Employee } from './employee.entity';
import { Location } from './location.entity';
import { LeaveType } from './leave-type.entity';

@Entity('balances')
@Unique(['employeeId', 'locationId', 'leaveTypeId'])
export class Balance {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Employee, (employee) => employee.balances, { eager: false })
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

  @Column({ type: 'real', default: 0 })
  entitledDays: number;

  @Column({ type: 'real', default: 0 })
  usedDays: number;

  @Column({ type: 'real', default: 0 })
  pendingDays: number;

  @Column({ nullable: true })
  lastSyncedAt: Date;

  @Column({ nullable: true })
  hcmBalanceHash: string;

  @Column({ default: 'SYNCED' })
  syncStatus: string;

  get availableDays(): number {
    return this.entitledDays - this.usedDays - this.pendingDays;
  }
}
