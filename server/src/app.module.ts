import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './common/auth.guard';
import { DbService } from './db/db.service';
import { AuthController } from './modules/auth.controller';
import { AuthService } from './modules/auth.service';
import { DocumentsController } from './modules/documents.controller';
import { DocumentsService } from './modules/documents.service';
import { EstimatesController } from './modules/estimates.controller';
import { EstimatesService } from './modules/estimates.service';
import { MastersController } from './modules/masters.controller';
import { MastersService } from './modules/masters.service';
import { ReportsController } from './modules/reports.controller';
import { ReportsService } from './modules/reports.service';
import { OldGoldController } from './modules/oldgold.controller';
import { OldGoldService } from './modules/oldgold.service';
import { SecurityController } from './modules/security.controller';
import { SecurityService } from './modules/security.service';
import { PdfService } from './pdf/pdf.service';
import { DataController } from './modules/data.controller';
import { DataService } from './modules/data.service';
import { AttendanceController } from './modules/attendance.controller';
import { AttendanceService } from './modules/attendance.service';
import { DuesController } from './modules/dues.controller';
import { InventoryController } from './modules/inventory.controller';
import { InventoryService } from './modules/inventory.service';
import { DuesService } from './modules/dues.service';

@Module({
  controllers: [AuthController, MastersController, EstimatesController, DocumentsController, ReportsController, SecurityController, OldGoldController, DataController, AttendanceController, DuesController, InventoryController],
  providers: [
    DbService, PdfService, AuthService, MastersService, EstimatesService, DocumentsService, ReportsService, SecurityService, OldGoldService, DataService, AttendanceService, DuesService, InventoryService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
