import { settings } from "omp-delivery-core";
import { register } from "omp-delivery-fabric";
import { providers } from "./index.js";

export default function extension(omp) {
  register(omp, settings(), { providers });
}
