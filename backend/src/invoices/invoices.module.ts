import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { OrdersModule } from '../orders/orders.module';
import { InvoicesController } from './invoices.controller';
import { InvoicesRepository } from './invoices.repository';
import { InvoicesService } from './invoices.service';

import { FocusClient } from './focus.client';
import { TransmissionsController } from './transmissions.controller';
import { TransmissionsService } from './transmissions.service';
@Module({
  imports: [AuditModule, OrdersModule],
  controllers: [InvoicesController, TransmissionsController],
  providers: [
    InvoicesRepository,
    InvoicesService,
    FocusClient,
    TransmissionsService,
  ],
})
export class InvoicesModule {}
