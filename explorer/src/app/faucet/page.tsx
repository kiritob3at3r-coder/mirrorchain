import { FaucetForm } from './FaucetForm';

export const dynamic = 'force-dynamic';

export default function FaucetPage() {
  return (
    <div className="max-w-xl mx-auto space-y-6">
      <h1 className="text-2xl font-semibold">Faucet</h1>
      <div className="card p-6">
        <FaucetForm />
      </div>
    </div>
  );
}
