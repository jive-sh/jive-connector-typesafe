import { connector } from "./connector";

export const { create, get, list, update, remove, classify } = connector.resourceType("classifier");
