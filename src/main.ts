import { bootstrapApplication } from '@angular/platform-browser';
import { AppComponent } from './app/app.component';
import { appConfig } from './app/app.config';

bootstrapApplication(AppComponent, appConfig).catch(error => {
  // Bootstrap errors are intentionally surfaced to the browser console.
  console.error('Unable to start SDRAM Lab:', error);
});
