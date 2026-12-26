import { connector } from "./connector";

export const {
  status,
  forOrganization,
  types,
  schema,
  forget,
  allow,
  issue,
  sealedOf,
  beginRefresh,
  reseal,
  releaseRefresh,
  expireSignIn,
  recordSetupStep,
  configurePasskeySigner,
  passkeySignerOf,
} = connector.connection;
export const completeSetupStep: typeof connector.connection.completeSetupStep = connector.connection.completeSetupStep;
export const { offers, exportSealed } = connector.connection;
export const request: typeof connector.connection.request = connector.connection.request;
export const importSealed: typeof connector.connection.importSealed = connector.connection.importSealed;
export const store: typeof connector.connection.store = connector.connection.store;
export const ofOrganization: typeof connector.connection.ofOrganization = connector.connection.ofOrganization;
export const connect: typeof connector.connection.connect = connector.connection.connect;
export const disconnect: typeof connector.connection.disconnect = connector.connection.disconnect;
export const authorized: typeof connector.connection.authorized = connector.connection.authorized;
