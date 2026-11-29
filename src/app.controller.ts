import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AppService } from './app.service';

@ApiTags('Health')
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  @ApiOperation({ summary: 'Health check / root greeting' })
  @ApiResponse({ status: 200, description: 'Returns service greeting' })
  getHello(): string {
    return this.appService.getHello();
  }
}
