import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
} from 'typeorm';
import { SyncRun } from './sync-run.entity';
import { Balance } from './balance.entity';

@Entity('discrepancies')
export class Discrepancy {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => SyncRun, { nullable: true })
  @JoinColumn({ name: 'syncRunId' })
  syncRun: SyncRun;

  @Column({ nullable: true })
  syncRunId: string;

  @ManyToOne(() => Balance)
  @JoinColumn({ name: 'balanceId' })
  balance: Balance;

  @Column()
  balanceId: string;

  @Column({ type: 'real' })
  localEntitled: number;

  @Column({ type: 'real' })
  localUsed: number;

  @Column({ type: 'real' })
  hcmEntitled: number;

  @Column({ type: 'real' })
  hcmUsed: number;

  @Column({ nullable: true })
  resolution: string;

  @Column({ nullable: true })
  resolvedAt: Date;

  @CreateDateColumn()
  createdAt: Date;
}
