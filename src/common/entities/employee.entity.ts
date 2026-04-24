import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
} from 'typeorm';
import { Balance } from './balance.entity';
import { TimeOffRequest } from './time-off-request.entity';

@Entity('employees')
export class Employee {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  hcmEmployeeId: string;

  @Column()
  email: string;

  @Column()
  name: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @OneToMany(() => Balance, (balance) => balance.employee)
  balances: Balance[];

  @OneToMany(() => TimeOffRequest, (request) => request.employee)
  timeOffRequests: TimeOffRequest[];
}
