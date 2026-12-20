import { LiaLoader } from "@/components/lia-loader";

/** Pantalla de carga de una sección: la usan los `loading.tsx` de `app/(app)/`. */
export function AppLoading() {
  return (
    <div className="flex h-full min-h-[60vh] w-full items-center justify-center">
      <LiaLoader size={128} />
    </div>
  );
}
