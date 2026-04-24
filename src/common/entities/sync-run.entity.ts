import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('sync_runs')
export class SyncRun {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  syncType: string;

  @Column()
  status: string;

  @Column({ default: 0 })
  recordsReceived: number;

  @Column({ default: 0 })
  recordsUpdated: number;

  @Column({ default: 0 })
  discrepanciesFound: number;

  @Column({ nullable: true })
  errorMessage: string;

  @CreateDateColumn()
  startedAt: Date;

  @Column({ nullable: true })
  completedAt: Date;
}
