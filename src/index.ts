import type { ProviderDefinition } from '@vault-flow/provider-api';
import { BlueskySavedProvider } from './provider';

const createBlueskySavedProvider: ProviderDefinition = () => new BlueskySavedProvider();

export default createBlueskySavedProvider;
