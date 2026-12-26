import { useCloseAppModal as upstreamUseCloseAppModal } from "../../components/sidebar/mainAppLocation";

export const useCloseAppModal = upstreamUseCloseAppModal as unknown as () => (options?: {
  readonly reportClose?: boolean;
}) => Promise<void>;
