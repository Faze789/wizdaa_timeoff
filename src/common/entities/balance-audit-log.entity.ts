import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
} from 'typeorm';
import { Balance } from './balance.entity';

@Entity('balance_audit_logs')
export class BalanceAuditLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Balance)
  @JoinColumn({ name: 'balanceId' })
  balance: Balance;

  @Column()
  balanceId: string;

  @Column({ nullable: true })
  requestId: string;

  @Column({ type: 'real' })
  previousEntitled: number;

  @Column({ type: 'real' })
  previousUsed: number;

  @Column({ type: 'real' })
  previousPending: number;

  @Column({ type: 'real' })
  newEntitled: number;

  @Column({ type: 'real' })
  newUsed: number;

  @Column({ type: 'real' })
  newPending: number;

  @Column()
  changeSource: string;

  @Column({ nullable: true })
  changeReason: string;

  @Column({ nullable: true })
  idempotencyKey: string;

  @CreateDateColumn()
  createdAt: Date;
}
