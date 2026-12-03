#!/usr/bin/env node
/**
 * CDK entry point. `cdk synth` only; deploy needs the owner's explicit approval (AWS-9).
 * No `env` is set, so synthesis needs no AWS account, region or credentials.
 * Synthesis fails without `-c afterimage:budgetEmail=...`, so no deploy can skip the budget alarm (lib/app.ts).
 */
import { App } from 'aws-cdk-lib';
import { defineAfterimageApp } from '../lib/app';

defineAfterimageApp(new App({ analyticsReporting: false }));
