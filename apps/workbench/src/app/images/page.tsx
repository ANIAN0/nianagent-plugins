import { ImageWorkbench } from "@/images/workbench"
import "./images.css"

export const metadata = { title: "影像工作台 · Moon" }

export default function ImagesPage() {
  return (
    <div className="iw-root shrink-0">
      <ImageWorkbench />
    </div>
  )
}
